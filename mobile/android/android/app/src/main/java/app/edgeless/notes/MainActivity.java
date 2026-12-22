package app.edgeless.notes;

import android.app.DownloadManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "EdgelessNative";
    private static final String EXTRA_HANDLED = "app.edgeless.notes.SHARE_HANDLED";
    private static final String BRIDGE_NAME = "edgelessNative";
    private static final int BACK_TIMEOUT_MS = 180;
    private static final int MAX_REQUEST_CHARS = 1_410_000;

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ShareLedger shares;
    private ExportSessions exports;
    private volatile JavaScriptReplyProxy activeReplyProxy;
    private volatile boolean destroyed;
    private boolean listenerAttached;
    private OnBackPressedCallback backCallback;
    private String pendingBackId;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        shares = new ShareLedger(this);
        exports = new ExportSessions(this);
        ioExecutor.execute(() -> {
            try {
                shares.prune();
            } catch (Exception e) {
                Log.w(TAG, "Could not load and prune the share ledger.");
            }
        });
        super.onCreate(savedInstanceState);
        configureSystemBars();
        configureBackNavigation();
    }

    @Override
    protected void load() {
        // Register before Capacitor starts the first navigation so the initial document gets the object.
        WebView webView = findViewById(com.getcapacitor.android.R.id.webview);
        if (webView != null) {
            if (!BuildConfig.APP_ORIGIN.isEmpty()
                    && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.addWebMessageListener(
                        webView, BRIDGE_NAME, Collections.singleton(BuildConfig.APP_ORIGIN), this::onPostMessage);
                listenerAttached = true;
                bridgeBuilder.addWebViewListener(new WebViewListener() {
                    @Override
                    public void onPageStarted(WebView view) {
                        activeReplyProxy = null;
                        pendingBackId = null;
                    }
                });
            }
            webView.setDownloadListener(this::enqueueHttpDownload);
        }
        super.load();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        if (intent == null || intent.getBooleanExtra(EXTRA_HANDLED, false)) return;
        super.onNewIntent(intent);
        setIntent(intent);
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        intent.putExtra(EXTRA_HANDLED, true);

        final String text;
        final List<Uri> uris = new ArrayList<>();
        try {
            text = sharedText(intent);
            if (Intent.ACTION_SEND.equals(action)) {
                Uri uri = getSharedUri(intent);
                if (uri != null) uris.add(uri);
            } else {
                List<Uri> multiple = getSharedUris(intent);
                if (multiple != null) uris.addAll(multiple);
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "Could not read the incoming share.");
            showToast("无法读取分享内容。");
            return;
        }

        ioExecutor.execute(() -> {
            try {
                if (shares.record(text, uris)) {
                    runOnUiThread(() -> sendEvent("share-ready", null));
                }
            } catch (Exception e) {
                Log.w(TAG, "Could not persist the incoming share.");
                showToast("保存分享失败，请重试。");
            }
        });
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        activeReplyProxy = null;
        pendingBackId = null;
        mainHandler.removeCallbacksAndMessages(null);
        WebView webView = webView();
        if (listenerAttached && webView != null) WebViewCompat.removeWebMessageListener(webView, BRIDGE_NAME);
        ioExecutor.execute(exports::abortAll);
        ioExecutor.shutdown();
        super.onDestroy();
    }

    private void onPostMessage(WebView view, WebMessageCompat message, Uri sourceOrigin,
            boolean isMainFrame, JavaScriptReplyProxy replyProxy) {
        if (!isMainFrame || !BuildConfig.APP_ORIGIN.equals(sourceOrigin.toString()) || destroyed) return;
        if (message.getType() != WebMessageCompat.TYPE_STRING) return;
        String json = message.getData();
        if (json == null || json.length() > MAX_REQUEST_CHARS) return;

        JSONObject request;
        String reqId;
        try {
            request = new JSONObject(json);
            reqId = requiredString(request, "reqId");
            if (reqId.length() > 128) return;
        } catch (JSONException | IllegalArgumentException e) {
            return;
        }

        activeReplyProxy = replyProxy;
        String action;
        try {
            action = requiredString(request, "action");
        } catch (IllegalArgumentException e) {
            reply(replyProxy, reqId, null, e.getMessage());
            return;
        }
        if ("backHandled".equals(action)) {
            Object handled = request.opt("handled");
            if (!(handled instanceof Boolean) || !reqId.equals(pendingBackId)) {
                reply(replyProxy, reqId, null, "Invalid or expired back response.");
                return;
            }
            pendingBackId = null;
            reply(replyProxy, reqId, new JSONObject(), null);
            if (!(Boolean) handled) defaultBack();
            return;
        }

        ioExecutor.execute(() -> {
            if (destroyed) return;
            try {
                JSONObject data = handleRequest(action, request);
                mainHandler.post(() -> reply(replyProxy, reqId, data, null));
            } catch (IllegalArgumentException e) {
                mainHandler.post(() -> reply(replyProxy, reqId, null, e.getMessage()));
            } catch (Exception e) {
                Log.w(TAG, "Native bridge I/O failed.");
                mainHandler.post(() -> reply(replyProxy, reqId, null, "Native file operation failed."));
            }
        });
    }

    private JSONObject handleRequest(String action, JSONObject request) throws Exception {
        switch (action) {
            case "listPendingShares":
                return shares.list();
            case "ackShare":
                shares.ack(requiredString(request, "shareId"));
                return new JSONObject();
            case "discardShareFile":
                shares.discardFile(requiredString(request, "shareId"), requiredString(request, "fileId"));
                return new JSONObject();
            case "readShareChunk":
                return shares.readChunk(requiredString(request, "fileId"),
                        requiredInteger(request, "offset"), requiredInteger(request, "length"));
            case "beginExport":
                return new JSONObject().put("exportId", exports.begin(requiredString(request, "fileName"),
                        requiredString(request, "mimeType"), requiredInteger(request, "totalSize")));
            case "writeExportChunk":
                return new JSONObject().put("written", exports.write(
                        requiredString(request, "exportId"), requiredString(request, "chunkBase64")));
            case "finishExport":
                String savedName = exports.finish(requiredString(request, "exportId"));
                showToast("已保存到 下载/Edgeless/" + savedName);
                return new JSONObject().put("savedName", savedName);
            case "abortExport":
                if (!exports.abort(requiredString(request, "exportId"))) {
                    throw new IllegalArgumentException("Could not remove the incomplete export.");
                }
                return new JSONObject();
            default:
                throw new IllegalArgumentException("Unknown native action.");
        }
    }

    private static String requiredString(JSONObject request, String key) {
        Object value = request.opt(key);
        if (!(value instanceof String) || ((String) value).isEmpty()) {
            throw new IllegalArgumentException("Missing or invalid " + key + ".");
        }
        return (String) value;
    }

    private static long requiredInteger(JSONObject request, String key) {
        Object value = request.opt(key);
        if (!(value instanceof Integer) && !(value instanceof Long)) {
            throw new IllegalArgumentException("Missing or invalid " + key + ".");
        }
        return ((Number) value).longValue();
    }

    private void reply(JavaScriptReplyProxy proxy, String reqId, JSONObject data, String error) {
        if (destroyed) return;
        try {
            JSONObject response = new JSONObject().put("reqId", reqId).put("ok", error == null);
            if (error == null) response.put("data", data);
            else response.put("error", error);
            proxy.postMessage(response.toString());
        } catch (JSONException | RuntimeException e) {
            Log.w(TAG, "Could not deliver native bridge reply.");
        }
    }

    private boolean sendEvent(String event, String reqId) {
        JavaScriptReplyProxy proxy = activeReplyProxy;
        if (destroyed || proxy == null) return false;
        try {
            JSONObject message = new JSONObject().put("event", event);
            if (reqId != null) message.put("reqId", reqId);
            proxy.postMessage(message.toString());
            return true;
        } catch (JSONException | RuntimeException e) {
            activeReplyProxy = null;
            return false;
        }
    }

    private void configureBackNavigation() {
        backCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (pendingBackId != null) return;
                String reqId = UUID.randomUUID().toString();
                pendingBackId = reqId;
                if (!sendEvent("back-pressed", reqId)) {
                    pendingBackId = null;
                    defaultBack();
                    return;
                }
                mainHandler.postDelayed(() -> {
                    if (reqId.equals(pendingBackId)) {
                        pendingBackId = null;
                        defaultBack();
                    }
                }, BACK_TIMEOUT_MS);
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backCallback);
    }

    private void defaultBack() {
        WebView webView = webView();
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            backCallback.setEnabled(false);
            try {
                getOnBackPressedDispatcher().onBackPressed();
            } finally {
                backCallback.setEnabled(true);
            }
        }
    }

    private WebView webView() {
        return getBridge() == null ? null : getBridge().getWebView();
    }

    private void configureSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setAppearanceLightStatusBars(true);
        controller.setAppearanceLightNavigationBars(true);

        WebView webView = webView();
        if (webView == null) return;
        ViewCompat.setOnApplyWindowInsetsListener(webView, (view, insets) -> {
            Insets padding = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.ime() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(webView);
    }

    private void enqueueHttpDownload(String url, String userAgent, String disposition, String mimeType, long length) {
        if (url == null) return;
        Uri uri = Uri.parse(url);
        if (!"https".equals(uri.getScheme()) && !"http".equals(uri.getScheme())) return;
        try {
            DownloadManager.Request request = new DownloadManager.Request(uri);
            String fileName = ExportSessions.safeName(URLUtil.guessFileName(url, disposition, mimeType));
            if (BuildConfig.APP_ORIGIN.equals(uri.getScheme() + "://" + uri.getEncodedAuthority())) {
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies != null && !cookies.isEmpty()) request.addRequestHeader("Cookie", cookies);
            }
            if (userAgent != null && !userAgent.isEmpty()) request.addRequestHeader("User-Agent", userAgent);
            if (mimeType != null && !mimeType.isEmpty()) request.setMimeType(mimeType);
            request.setTitle(fileName);
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "Edgeless/" + fileName);
            DownloadManager manager = getSystemService(DownloadManager.class);
            if (manager == null) throw new IllegalStateException("Download manager unavailable.");
            manager.enqueue(request);
            showToast("正在下载到 下载/Edgeless/" + fileName);
        } catch (RuntimeException e) {
            showToast("无法启动下载，请重试。");
        }
    }

    private static String sharedText(Intent intent) {
        String subject = textExtra(intent, Intent.EXTRA_SUBJECT);
        String text = textExtra(intent, Intent.EXTRA_TEXT);
        if (subject.isEmpty() || text.contains(subject)) return text;
        return text.isEmpty() ? subject : subject + "\n" + text;
    }

    private static String textExtra(Intent intent, String key) {
        CharSequence value = intent.getCharSequenceExtra(key);
        return value == null ? "" : value.toString().trim();
    }

    @SuppressWarnings("deprecation")
    private static Uri getSharedUri(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        }
        return intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> getSharedUris(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
        }
        return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
    }

    private void showToast(String message) {
        runOnUiThread(() -> {
            if (!destroyed) Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
        });
    }
}
