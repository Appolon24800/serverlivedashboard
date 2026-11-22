package local.serverlive.dashboard;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.TextView;

/** Full-brightness flashing screen shown while the wake alarm rings. */
public class AlarmActivity extends Activity {
    /* Two flashes per second, below the three per second photosensitivity limit. */
    private static final long HALF_CYCLE_MS = 250L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private TextView view;
    private boolean bright;

    private final Runnable flash = new Runnable() {
        @Override
        public void run() {
            if (!WakeAlarm.isActive()) {
                finish();
                return;
            }
            bright = !bright;
            view.setBackgroundColor(bright ? Color.WHITE : Color.RED);
            view.setTextColor(bright ? Color.BLACK : Color.WHITE);
            handler.postDelayed(this, HALF_CYCLE_MS);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setShowWhenLocked(true);
        setTurnScreenOn(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WindowManager.LayoutParams attributes = getWindow().getAttributes();
        attributes.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_FULL;
        getWindow().setAttributes(attributes);

        view = new TextView(this);
        view.setText("WAKE UP\nUnplug the charger to stop");
        view.setGravity(Gravity.CENTER);
        view.setTextSize(56);
        setContentView(view);
        if (getWindow().getInsetsController() != null) {
            getWindow().getInsetsController().hide(WindowInsets.Type.systemBars());
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        handler.post(flash);
    }

    @Override
    protected void onPause() {
        handler.removeCallbacks(flash);
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        /* Only unplugging the charger or a remote stop ends the alarm. */
    }
}
