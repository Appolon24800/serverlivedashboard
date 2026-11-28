package local.serverlive.dashboard;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.os.BatteryManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Keeps the screen on while the desktop computer is on, and off while it is not.
 * The tablet itself stays powered. A low battery also turns the screen off until it recovers.
 */
public class ComputerWatchService extends Service {
    private static final String TAG = "ServerLive";
    private static final String COMPUTER_HOST = "192.168.1.47";
    /* Any answer proves the computer is up, including a refused connection on this closed port. */
    private static final int PROBE_PORT = 9;
    private static final int CONNECT_TIMEOUT_MS = 1500;
    private static final long POLL_MS = 10_000L;
    private static final int MISSES_BEFORE_OFF = 3;
    private static final int LOW_BATTERY = 25;
    private static final int RESUME_BATTERY = 60;
    private static final String ADB_WIFI = "adb_wifi_enabled";
    /* Global setting written over adb: 0 turns the screen off, 1 to 255 turn it on at that brightness. */
    private static final String SCREEN_LEVEL = "serverlive_screen";
    static final int SCREEN_AUTO = -1;
    private static final String CHANNEL = "computer-watch";

    private AlarmManager alarms;
    private PowerManager power;
    private HandlerThread thread;
    private Handler handler;
    private Boolean computerOn = null;
    private int misses = 0;
    private Thread wakeListener;
    private volatile boolean running = true;
    private final AlarmManager.OnAlarmListener tick = this::check;

    static void start(Context context) {
        context.startForegroundService(new Intent(context, ComputerWatchService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Computer watch", NotificationManager.IMPORTANCE_MIN);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        Notification notification = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(getApplicationInfo().icon)
                .setContentTitle("Server Live")
                .setContentText("Following your computer")
                .setOngoing(true)
                .build();
        startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);

        alarms = getSystemService(AlarmManager.class);
        power = getSystemService(PowerManager.class);
        thread = new HandlerThread("computer-watch");
        thread.start();
        handler = new Handler(thread.getLooper());
        handler.post(this::check);

        WakeAlarm.recover(this);
        wakeListener = new Thread(this::listenForWake, "wake-listener");
        wakeListener.setDaemon(true);
        wakeListener.start();
    }

    /* Long-polls the NAS, so an alarm request arrives at once without a constant data stream. */
    private void listenForWake() {
        SharedPreferences prefs = getSharedPreferences("wake", MODE_PRIVATE);
        String seen = prefs.getString("seen", "");
        boolean announced = false;
        while (running) {
            HttpURLConnection connection = null;
            try {
                URL url = new URL(MainActivity.API_ORIGIN + "/api/wake/wait?seen=" + seen);
                connection = (HttpURLConnection) url.openConnection();
                connection.setConnectTimeout(5000);
                connection.setReadTimeout(40_000);
                int status = connection.getResponseCode();
                if (status != 200) {
                    Thread.sleep(60_000L);
                    continue;
                }
                JSONObject reply = new JSONObject(readAll(connection.getInputStream()));
                if (!announced) {
                    announced = true;
                    Log.i(TAG, "Wake listener connected");
                }
                String id = reply.optString("id", "");
                if (!id.isEmpty() && !id.equals(seen)) {
                    seen = id;
                    prefs.edit().putString("seen", seen).commit();
                    WakeAlarm.start(this);
                } else if (reply.optBoolean("stop", false)) {
                    WakeAlarm.stop();
                }
            } catch (InterruptedException stopping) {
                return;
            } catch (Exception unavailable) {
                announced = false;
                try {
                    Thread.sleep(5000L);
                } catch (InterruptedException stopping) {
                    return;
                }
            } finally {
                if (connection != null) connection.disconnect();
            }
        }
    }

    private static String readAll(InputStream input) throws IOException {
        try (InputStream body = input) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] chunk = new byte[512];
            for (int size = body.read(chunk); size >= 0 && out.size() < 4096; size = body.read(chunk)) {
                out.write(chunk, 0, size);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        wakeListener.interrupt();
        alarms.cancel(tick);
        thread.quitSafely();
        super.onDestroy();
    }

    private void check() {
        PowerManager.WakeLock lock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "serverlive:check");
        lock.acquire(5000);
        try {
            keepWirelessDebugging();
            record(probeComputer());
            applyScreen();
        } finally {
            if (lock.isHeld()) lock.release();
            scheduleNext();
        }
    }

    /* Returns null when the tablet cannot tell, so a Wi-Fi drop never changes the screen. */
    private Boolean probeComputer() {
        if (getSystemService(ConnectivityManager.class).getActiveNetwork() == null) return null;
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress(COMPUTER_HOST, PROBE_PORT), CONNECT_TIMEOUT_MS);
            return Boolean.TRUE;
        } catch (IOException error) {
            String message = String.valueOf(error.getMessage());
            if (message.contains("ECONNREFUSED")) return Boolean.TRUE;
            if (message.contains("ENETUNREACH") || message.contains("EPERM") || message.contains("EACCES")) return null;
            return Boolean.FALSE;
        }
    }

    private void record(Boolean online) {
        if (online == null) return;
        Boolean previous = computerOn;
        if (online) {
            misses = 0;
            computerOn = Boolean.TRUE;
        } else if (++misses >= MISSES_BEFORE_OFF) {
            computerOn = Boolean.FALSE;
        }
        if (computerOn != null && !computerOn.equals(previous)) {
            Log.i(TAG, "Computer is now " + (computerOn ? "on" : "off"));
        }
    }

    private void applyScreen() {
        if (WakeAlarm.isActive()) return;
        boolean wantScreen;
        int level = screenLevel(getContentResolver());
        if (level >= 0) {
            wantScreen = level > 0;
        } else {
            if (computerOn == null) return;
            wantScreen = computerOn && !batteryRecovering();
        }
        boolean screenOn = power.isInteractive();
        if (wantScreen && !screenOn) wakeScreen();
        else if (!wantScreen && screenOn) lockScreen();
    }

    /* Returns the level set over adb, or SCREEN_AUTO when the screen should follow the computer. */
    static int screenLevel(ContentResolver resolver) {
        return Settings.Global.getInt(resolver, SCREEN_LEVEL, SCREEN_AUTO);
    }

    private boolean batteryRecovering() {
        SharedPreferences prefs = getSharedPreferences("power", MODE_PRIVATE);
        boolean recovering = prefs.getBoolean("recovering", false);
        int level = getSystemService(BatteryManager.class).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        if (level > 0) {
            if (level <= LOW_BATTERY) recovering = true;
            else if (level >= RESUME_BATTERY) recovering = false;
            prefs.edit().putBoolean("recovering", recovering).apply();
        }
        return recovering;
    }

    private void lockScreen() {
        DevicePolicyManager policy = getSystemService(DevicePolicyManager.class);
        if (policy.isAdminActive(new ComponentName(this, AdminReceiver.class))) policy.lockNow();
    }

    @SuppressWarnings("deprecation")
    private void wakeScreen() {
        PowerManager.WakeLock lock = power.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP,
                "serverlive:wake");
        lock.acquire(5000);
    }

    /* Android turns wireless debugging off at boot; an enclosed tablet needs it back. */
    private void keepWirelessDebugging() {
        if (checkSelfPermission(android.Manifest.permission.WRITE_SECURE_SETTINGS) != PackageManager.PERMISSION_GRANTED) return;
        if (Settings.Global.getInt(getContentResolver(), ADB_WIFI, 0) != 1) {
            Settings.Global.putInt(getContentResolver(), ADB_WIFI, 1);
        }
    }

    private void scheduleNext() {
        long next = SystemClock.elapsedRealtime() + POLL_MS;
        if (alarms.canScheduleExactAlarms()) {
            alarms.setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, next, "serverlive:computer", tick, handler);
        } else {
            alarms.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, next, "serverlive:computer", tick, handler);
        }
    }
}
