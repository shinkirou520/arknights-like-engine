package dev.arksim.simulator;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;
import java.util.Map;

/**
 * Serves the bundled site from assets/www under a real https origin, so ES modules, fetch and
 * localStorage behave exactly as in a browser. The host is reserved by Google for this purpose and
 * never resolves; requests to it are answered here and never reach the network.
 */
final class WebAssets {
    static final String HOST = "appassets.androidplatform.net";
    static final String HOME = "https://" + HOST + "/index.html";

    private static final Map<String, String> NO_CACHE = Collections.singletonMap("Cache-Control", "no-cache");

    private final AssetManager assets;

    WebAssets(AssetManager assets) {
        this.assets = assets;
    }

    static boolean owns(Uri url) {
        return "https".equals(url.getScheme()) && HOST.equals(url.getHost());
    }

    WebResourceResponse open(Uri url) {
        String path = url.getPath();
        if (path == null || path.equals("/")) path = "/index.html";
        if (!path.contains("..")) {
            try {
                String mime = mimeOf(path);
                String charset = mime.startsWith("text/") || mime.endsWith("json") || mime.endsWith("xml") ? "utf-8" : null;
                return new WebResourceResponse(mime, charset, 200, "OK", NO_CACHE, assets.open("www" + path));
            } catch (IOException notFound) {
                // Fall through to 404.
            }
        }
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", NO_CACHE, new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeOf(String path) {
        switch (path.substring(path.lastIndexOf('.') + 1)) {
            case "html": return "text/html";
            case "js": return "text/javascript";
            case "css": return "text/css";
            case "json": return "application/json";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "webp": return "image/webp";
            case "jpg": case "jpeg": return "image/jpeg";
            case "woff2": return "font/woff2";
            case "woff": return "font/woff";
            default: return "application/octet-stream";
        }
    }
}
