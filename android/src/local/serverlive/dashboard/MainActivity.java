package local.serverlive.dashboard;

import android.app.Activity;
import android.app.KeyguardManager;
import android.database.ContentObserver;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.Map;

/** Fullscreen shell that serves the bundled dashboard from a secure, offline origin. */
public class MainActivity extends Activity {
    private static final String TAG = "ServerLive";
    /* Android reserves this host for app assets, so it never reaches the network. */
    private static final String HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + HOST + "/index.html";
    /* The dashboard API on the NAS, the only network host this app talks to. */
    static final String API_ORIGIN = "http://192.168.1.39:30874";
    private static final int SURFACE = 0xff1e100e;
    private static final float SCREEN_BRIGHTNESS = 1f;

    private WebView webView;
    /* Whether the dashboard is the activity in front, and whether its last pause came from the
       screen turning off. ComputerWatchService brings the dashboard back when it is not. */
    static volatile boolean inFront;
    static volatile boolean pausedForScreenOff;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setShowWhenLocked(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setDecorFitsSystemWindows(false);
        applyBrightness();
        watchBrightness();
        createWebView();
        hideSystemBars();
        ComputerWatchService.start(this);
    }

    /* The full brightness while the screen follows the computer, or the level set over adb. */
    private void applyBrightness() {
        int level = ComputerWatchService.screenLevel(getContentResolver());
        float brightness = level < 0 ? SCREEN_BRIGHTNESS : Math.max(level, 1) / 255f;
        WindowManager.LayoutParams attributes = getWindow().getAttributes();
        attributes.screenBrightness = brightness;
        getWindow().setAttributes(attributes);
    }

    /* Applies a level again when it is changed while the screen is on. */
    private void watchBrightness() {
        ContentObserver observer = new ContentObserver(new Handler(Looper.getMainLooper())) {
            @Override
            public void onChange(boolean selfChange) {
                applyBrightness();
            }
        };
        getContentResolver().registerContentObserver(Settings.Global.getUriFor("serverlive_screen"), false, observer);
    }

    private void createWebView() {        webView = new WebView(this);
        webView.setBackgroundColor(SURFACE);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setTextZoom(100);

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR
                        || message.messageLevel() == ConsoleMessage.MessageLevel.WARNING) {
                    Log.e(TAG, message.message() + " (" + message.sourceId() + ":" + message.lineNumber() + ")");
                }
                return true;
            }
        });
        webView.setWebViewClient(new AssetClient());
        setContentView(webView);
        webView.loadUrl(START_URL);
    }

    private void hideSystemBars() {
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller == null) return;
        controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(WindowInsets.Type.systemBars());
    }

    private final class AssetClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !HOST.equals(request.getUrl().getHost());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String path = url.getPath();
            if (!"https".equals(url.getScheme()) || !HOST.equals(url.getHost()) || path == null || path.contains("..")) {
                return error(403, "Forbidden");
            }
            if (path.startsWith("/api/")) {
                return "GET".equals(request.getMethod()) ? proxyApi(url, path) : error(405, "Method Not Allowed");
            }
            String asset = "web" + ("/".equals(path) ? "/index.html" : path);
            try {
                Map<String, String> headers = Collections.singletonMap("Cache-Control", "no-store");
                return new WebResourceResponse(mimeType(asset), "UTF-8", 200, "OK", headers, getAssets().open(asset));
            } catch (IOException missing) {
                return error(404, "Not Found");
            }
        }

        /* An unattended device must recover from a WebView crash by itself. */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            Log.e(TAG, "Renderer stopped, reloading the dashboard");
            ViewGroup parent = (ViewGroup) view.getParent();
            if (parent != null) parent.removeView(view);
            view.destroy();
            createWebView();
            return true;
        }
    }

    /* WebView blocks secure pages from calling LAN hosts, so the app forwards API reads itself. */
    private static WebResourceResponse proxyApi(Uri url, String path) {
        try {
            String query = url.getEncodedQuery();
            URL target = new URL(API_ORIGIN + url.getEncodedPath() + (query == null ? "" : "?" + query));
            HttpURLConnection connection = (HttpURLConnection) target.openConnection();
            connection.setConnectTimeout(5000);
            /* The event stream sends a heartbeat every 15 seconds. */
            connection.setReadTimeout("/api/events".equals(path) ? 45000 : 15000);
            int status = connection.getResponseCode();
            InputStream body = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (body == null) body = new ByteArrayInputStream(new byte[0]);
            String type = connection.getContentType();
            String mime = type == null ? "application/octet-stream" : type.split(";")[0].trim();
            String reason = connection.getResponseMessage();
            Map<String, String> headers = Collections.singletonMap("Cache-Control", "no-store");
            return new WebResourceResponse(mime, "UTF-8", status, reason == null || reason.isEmpty() ? "OK" : reason, headers, body);
        } catch (IOException unavailable) {
            Log.w(TAG, "API request failed: " + unavailable.getClass().getSimpleName() + " " + unavailable.getMessage());
            return error(502, "Bad Gateway");
        }
    }

    private static WebResourceResponse error(int status, String reason) {
        return new WebResourceResponse("text/plain", "UTF-8", status, reason,
                Collections.<String, String>emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeType(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onResume() {
        super.onResume();
        inFront = true;
        pausedForScreenOff = false;
        dismissKeyguard();
        webView.onResume();
        webView.resumeTimers();
        hideSystemBars();
    }

    /* The lock screen has no credential, so it goes as soon as the dashboard is in front.
       The tablet is then really unlocked, and another activity can take the front without
       leaving a lock screen behind. */
    private void dismissKeyguard() {
        KeyguardManager keyguard = getSystemService(KeyguardManager.class);
        if (keyguard.isKeyguardLocked()) keyguard.requestDismissKeyguard(this, null);
    }

    @Override
    protected void onPause() {
        inFront = false;
        /* The power state changes before the screen off pauses the activity, so this tells
           that pause from one caused by another activity taking the front. */
        pausedForScreenOff = !getSystemService(PowerManager.class).isInteractive();
        webView.onPause();
        super.onPause();
    }

    /* Stop all page work while the screen is off so the battery can recharge. */
    @Override
    protected void onStop() {
        webView.pauseTimers();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        webView.destroy();
        super.onDestroy();
    }
}
