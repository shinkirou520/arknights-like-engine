package dev.arksim.simulator;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Bitmap;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.DisplayCutout;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** Full-screen landscape WebView around the bundled simulator. */
public final class MainActivity extends Activity {
    /** color-mix() and container queries; every WebView updated since 2023 has them. */
    private static final int MIN_WEBVIEW = 111;
    private static final int REQUEST_OPEN = 1;
    private static final int REQUEST_SAVE = 2;

    /** Holds the WebView; padded for the keyboard, because a WebView ignores its own padding. */
    private FrameLayout root;
    private WebView web;
    private WebAssets assets;
    private ValueCallback<Uri[]> openCallback;
    private String pendingText;
    private long lastBack;
    private long lastRestart;
    /** CSS for the display cutout, applied to every page. */
    private String insetScript = "";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        assets = new WebAssets(getAssets());
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.background));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            onInsets(insets);
            return insets;
        });
        setContentView(root);
        createWebView();
        if (state == null || web.restoreState(state) == null) web.loadUrl(WebAssets.HOME);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
        warnIfOutdated();
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void createWebView() {
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.background));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        // Long press would open the text-selection toolbar in the middle of a drag.
        web.setOnLongClickListener(v -> web.getHitTestResult().getType() != WebView.HitTestResult.EDIT_TEXT_TYPE);
        web.setHapticFeedbackEnabled(true);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        // The layout is already sized for phones; the system font scale would break the HUD.
        s.setTextZoom(100);

        web.addJavascriptInterface(new ShellBridge(this), "AndroidShell");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        root.removeAllViews();
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
    }

    // ------------------------------------------------------------------------------------------
    // Window
    // ------------------------------------------------------------------------------------------

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) hideSystemBars();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            c.hide(WindowInsets.Type.systemBars());
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    /** Tell the page how far to stay clear of the display cutout, and make room for the keyboard. */
    private void onInsets(WindowInsets insets) {
        int l = 0, t = 0, r = 0, b = 0;
        if (Build.VERSION.SDK_INT >= 28) {
            DisplayCutout cut = insets.getDisplayCutout();
            if (cut != null) {
                l = cut.getSafeInsetLeft();
                t = cut.getSafeInsetTop();
                r = cut.getSafeInsetRight();
                b = cut.getSafeInsetBottom();
            }
        }
        if (Build.VERSION.SDK_INT >= 30) {
            Insets ime = insets.getInsets(WindowInsets.Type.ime());
            root.setPadding(0, 0, 0, ime.bottom);
        }
        float d = getResources().getDisplayMetrics().density;
        insetScript = String.format(Locale.ROOT,
                "(function(s){s.setProperty('--inset-l','%.1fpx');s.setProperty('--inset-t','%.1fpx');s.setProperty('--inset-r','%.1fpx');s.setProperty('--inset-b','%.1fpx')})(document.documentElement.style)",
                l / d, t / d, r / d, b / d);
        if (web != null) web.evaluateJavascript(insetScript, null);
    }

    void keepScreenOn(boolean on) {
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    void haptic(String kind) {
        int effect = HapticFeedbackConstants.VIRTUAL_KEY;
        if ("tick".equals(kind)) effect = HapticFeedbackConstants.CLOCK_TICK;
        else if (Build.VERSION.SDK_INT >= 30) effect = "reject".equals(kind) ? HapticFeedbackConstants.REJECT : HapticFeedbackConstants.CONFIRM;
        web.performHapticFeedback(effect);
    }

    // ------------------------------------------------------------------------------------------
    // Back
    // ------------------------------------------------------------------------------------------

    @Override
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation")
    public void onBackPressed() {
        goBack();
    }

    /** The page goes back first (close a panel, leave a screen); at the root, press twice to exit. */
    private void goBack() {
        if (web == null) return;
        web.evaluateJavascript("!!(window.__akBack && window.__akBack())", handled -> {
            if ("true".equals(handled)) return;
            long now = SystemClock.uptimeMillis();
            if (now - lastBack < 2000) finish();
            else {
                lastBack = now;
                Toast.makeText(this, R.string.press_back_again, Toast.LENGTH_SHORT).show();
            }
        });
    }

    // ------------------------------------------------------------------------------------------
    // Files
    // ------------------------------------------------------------------------------------------

    void saveFile(String name, String mime, String text) {
        pendingText = text;
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mime)
                .putExtra(Intent.EXTRA_TITLE, name);
        start(i, REQUEST_SAVE);
    }

    @SuppressWarnings("deprecation")
    private boolean start(Intent i, int request) {
        try {
            startActivityForResult(i, request);
            return true;
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, R.string.no_file_app, Toast.LENGTH_LONG).show();
            return false;
        }
    }

    private static Uri[] chosen(Intent data) {
        if (data == null) return null;
        ClipData many = data.getClipData();
        if (many == null) return data.getData() == null ? null : new Uri[] {data.getData()};
        Uri[] out = new Uri[many.getItemCount()];
        for (int i = 0; i < out.length; i++) out[i] = many.getItemAt(i).getUri();
        return out;
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == REQUEST_OPEN && openCallback != null) {
            openCallback.onReceiveValue(result == RESULT_OK ? chosen(data) : null);
            openCallback = null;
        } else if (request == REQUEST_SAVE) {
            String text = pendingText;
            pendingText = null;
            if (result != RESULT_OK || data == null || data.getData() == null || text == null) return;
            try (OutputStream out = getContentResolver().openOutputStream(data.getData(), "wt")) {
                if (out == null) throw new IOException("no stream");
                out.write(text.getBytes(StandardCharsets.UTF_8));
                Toast.makeText(this, R.string.saved, Toast.LENGTH_SHORT).show();
            } catch (IOException | SecurityException e) {
                Toast.makeText(this, getString(R.string.save_failed, e.getMessage()), Toast.LENGTH_LONG).show();
            }
        }
    }

    // ------------------------------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------------------------------

    @Override
    protected void onPause() {
        // Fires visibilitychange in the page, which pauses the battle.
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        root.removeAllViews();
        if (web != null) web.destroy();
        super.onDestroy();
    }

    private void warnIfOutdated() {
        PackageInfo info = WebView.getCurrentWebViewPackage();
        if (info == null || info.versionName == null) return;
        int major;
        try {
            major = Integer.parseInt(info.versionName.split("\\.")[0]);
        } catch (NumberFormatException e) {
            return;
        }
        if (major >= MIN_WEBVIEW) return;
        new AlertDialog.Builder(this)
                .setTitle(R.string.webview_old_title)
                .setMessage(getString(R.string.webview_old_text, info.versionName, MIN_WEBVIEW))
                .setPositiveButton(R.string.ok, null)
                .show();
    }

    // ------------------------------------------------------------------------------------------
    // WebView clients
    // ------------------------------------------------------------------------------------------

    private final class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return WebAssets.owns(request.getUrl()) ? assets.open(request.getUrl()) : null;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (WebAssets.owns(url)) return false;
            String scheme = url.getScheme();
            if ("https".equals(scheme) || "http".equals(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException ignored) {
                    // No browser installed.
                }
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (!insetScript.isEmpty()) view.evaluateJavascript(insetScript, null);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!insetScript.isEmpty()) view.evaluateJavascript(insetScript, null);
        }

        /** The renderer was killed (usually memory pressure in the background): start over. */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view != web) return true;
            root.removeView(view);
            view.destroy();
            // One restart covers the renderer being reclaimed; dying again right away means it cannot
            // run here, and retrying forever would only drain the battery.
            long now = SystemClock.uptimeMillis();
            boolean again = lastRestart != 0 && now - lastRestart < 60_000;
            lastRestart = now;
            if (again) {
                Toast.makeText(MainActivity.this, R.string.webview_crashed, Toast.LENGTH_LONG).show();
                web = null;
                finish();
                return true;
            }
            createWebView();
            web.loadUrl(WebAssets.HOME);
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (openCallback != null) openCallback.onReceiveValue(null);
            openCallback = callback;
            String[] types = params.getAcceptTypes();
            boolean image = types.length > 0 && types[0].startsWith("image/");
            // JSON files rarely carry the right MIME type on Android, so show everything for those.
            Intent i = new Intent(Intent.ACTION_GET_CONTENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(image ? "image/*" : "*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            if (!start(i, REQUEST_OPEN)) {
                openCallback = null;
                return false;
            }
            return true;
        }
    }
}
