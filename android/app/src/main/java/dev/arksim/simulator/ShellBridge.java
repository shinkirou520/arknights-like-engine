package dev.arksim.simulator;

import android.webkit.JavascriptInterface;

/**
 * window.AndroidShell in the page; the web side is src/platform/index.ts. Only the bundled pages
 * ever run in this WebView (MainActivity opens every other link in the browser), so nothing else can
 * reach these methods. Calls arrive on a WebView thread.
 */
final class ShellBridge {
    private final MainActivity activity;

    ShellBridge(MainActivity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public void saveFile(String name, String mime, String text) {
        activity.runOnUiThread(() -> activity.saveFile(name, mime, text));
    }

    @JavascriptInterface
    public void haptic(String kind) {
        activity.runOnUiThread(() -> activity.haptic(kind));
    }

    @JavascriptInterface
    public void keepScreenOn(boolean on) {
        activity.runOnUiThread(() -> activity.keepScreenOn(on));
    }

    @JavascriptInterface
    public String version() {
        return BuildConfig.VERSION_NAME;
    }
}
