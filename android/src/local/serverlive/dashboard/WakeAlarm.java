package local.serverlive.dashboard;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.BatteryManager;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

/** Loud alarm that runs until the charger is unplugged, a remote stop, or the safety limit. */
final class WakeAlarm {
    private static final String TAG = "ServerLive";
    private static final long MAX_MS = 30 * 60_000L;
    private static final long UNPLUG_CONFIRM_MS = 1200L;
    private static final int SAMPLE_RATE = 44_100;
    private static final int NOTIFICATION_ID = 2;
    private static final String CHANNEL = "wake-alarm";
    private static final String PREFS = "wake-restore";

    private static WakeAlarm current;

    private final Context context;
    private final AudioManager audio;
    private final NotificationManager notifications;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final PowerManager.WakeLock screenLock;
    private volatile boolean playing = true;
    private Thread siren;

    private final Runnable confirmUnplug = this::stopIfUnplugged;
    private final BroadcastReceiver unplugged = new BroadcastReceiver() {
        @Override
        public void onReceive(Context ignored, Intent intent) {
            main.removeCallbacks(confirmUnplug);
            main.postDelayed(confirmUnplug, UNPLUG_CONFIRM_MS);
        }
    };

    static synchronized boolean isActive() {
        return current != null;
    }

    static synchronized void start(Context context) {
        if (current != null) return;
        Log.w(TAG, "Wake alarm started");
        current = new WakeAlarm(context.getApplicationContext());
        current.begin();
    }

    static synchronized void stop() {
        if (current == null) return;
        WakeAlarm alarm = current;
        current = null;
        alarm.end();
        Log.w(TAG, "Wake alarm stopped");
    }

    /* Puts sound settings back if the app died while the alarm was ringing. */
    static synchronized void recover(Context context) {
        if (current != null) return;
        SharedPreferences saved = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (!saved.contains("volume")) return;
        restore(context.getSystemService(AudioManager.class),
                context.getSystemService(NotificationManager.class), saved);
    }

    @SuppressWarnings("deprecation")
    private WakeAlarm(Context context) {
        this.context = context;
        audio = context.getSystemService(AudioManager.class);
        notifications = context.getSystemService(NotificationManager.class);
        screenLock = context.getSystemService(PowerManager.class).newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP,
                "serverlive:alarm");
    }

    private void begin() {
        screenLock.acquire(MAX_MS);
        raiseSound();
        startSiren();
        IntentFilter filter = new IntentFilter(Intent.ACTION_POWER_DISCONNECTED);
        context.registerReceiver(unplugged, filter, Context.RECEIVER_NOT_EXPORTED);
        main.postDelayed(WakeAlarm::stop, MAX_MS);
        showFlash();
    }

    private void end() {
        playing = false;
        main.removeCallbacksAndMessages(null);
        try {
            context.unregisterReceiver(unplugged);
        } catch (IllegalArgumentException alreadyGone) {
            Log.w(TAG, "Unplug receiver was already removed");
        }
        if (siren != null) siren.interrupt();
        notifications.cancel(NOTIFICATION_ID);
        restore(audio, notifications, context.getSharedPreferences(PREFS, Context.MODE_PRIVATE));
        if (screenLock.isHeld()) screenLock.release();
    }

    private void stopIfUnplugged() {
        Intent battery = context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        int plugged = battery == null ? 0 : battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
        if (plugged == 0) stop();
    }

    private void raiseSound() {
        SharedPreferences.Editor saved = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        saved.putInt("volume", audio.getStreamVolume(AudioManager.STREAM_ALARM));
        saved.putBoolean("muted", audio.isStreamMute(AudioManager.STREAM_ALARM));
        int filter = notifications.getCurrentInterruptionFilter();
        saved.putInt("filter", filter);
        saved.commit();
        try {
            if (notifications.isNotificationPolicyAccessGranted()
                    && filter != NotificationManager.INTERRUPTION_FILTER_ALL
                    && filter != NotificationManager.INTERRUPTION_FILTER_ALARMS) {
                notifications.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALARMS);
            }
            audio.adjustStreamVolume(AudioManager.STREAM_ALARM, AudioManager.ADJUST_UNMUTE, 0);
            audio.setStreamVolume(AudioManager.STREAM_ALARM, audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0);
        } catch (SecurityException denied) {
            Log.e(TAG, "Could not raise alarm volume: " + denied.getMessage());
        }
    }

    private static void restore(AudioManager audio, NotificationManager notifications, SharedPreferences saved) {
        try {
            audio.setStreamVolume(AudioManager.STREAM_ALARM, saved.getInt("volume", 0), 0);
            if (saved.getBoolean("muted", false)) {
                audio.adjustStreamVolume(AudioManager.STREAM_ALARM, AudioManager.ADJUST_MUTE, 0);
            }
            int filter = saved.getInt("filter", NotificationManager.INTERRUPTION_FILTER_UNKNOWN);
            if (filter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN
                    && notifications.isNotificationPolicyAccessGranted()) {
                notifications.setInterruptionFilter(filter);
            }
        } catch (SecurityException denied) {
            Log.e(TAG, "Could not restore sound settings: " + denied.getMessage());
        }
        saved.edit().clear().commit();
    }

    private void startSiren() {
        siren = new Thread(this::playSiren, "wake-siren");
        siren.start();
    }

    private void playSiren() {
        int minimum = AudioTrack.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        short[] block = new short[SAMPLE_RATE / 4];
        AudioTrack track = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build())
                .setBufferSizeInBytes(Math.max(minimum, block.length * 2))
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build();
        try {
            track.setVolume(1f);
            track.play();
            double phase = 0;
            boolean high = false;
            while (playing) {
                double step = 2 * Math.PI * (high ? 1760 : 1175) / SAMPLE_RATE;
                for (int i = 0; i < block.length; i += 1) {
                    block[i] = (short) (Math.sin(phase) >= 0 ? Short.MAX_VALUE : -Short.MAX_VALUE);
                    phase = (phase + step) % (2 * Math.PI);
                }
                if (track.write(block, 0, block.length) < 0) break;
                high = !high;
            }
        } finally {
            try {
                track.pause();
                track.flush();
            } catch (IllegalStateException notPlaying) {
                Log.w(TAG, "Siren stopped before playback began");
            }
            track.release();
        }
    }

    private void showFlash() {
        Intent intent = new Intent(context, AlarmActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        PendingIntent open = PendingIntent.getActivity(context, 0, intent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Wake alarm", NotificationManager.IMPORTANCE_HIGH);
        channel.setSound(null, null);
        notifications.createNotificationChannel(channel);
        notifications.notify(NOTIFICATION_ID, new Notification.Builder(context, CHANNEL)
                .setSmallIcon(context.getApplicationInfo().icon)
                .setContentTitle("Wake up")
                .setContentText("Unplug the charger to stop")
                .setCategory(Notification.CATEGORY_ALARM)
                .setOngoing(true)
                .setFullScreenIntent(open, true)
                .build());
        try {
            context.startActivity(intent);
        } catch (RuntimeException blocked) {
            Log.w(TAG, "Alarm screen relies on its notification: " + blocked.getMessage());
        }
    }
}
