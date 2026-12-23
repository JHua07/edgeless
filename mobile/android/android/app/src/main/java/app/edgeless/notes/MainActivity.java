package app.edgeless.notes;

import android.Manifest;
import android.app.DownloadManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import com.getcapacitor.WebViewListener;

import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.File;

import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "EdgelessNative";
    private static final String EXTRA_HANDLED = "app.edgeless.notes.SHARE_HANDLED";
    private static final String ACTION_CONFIGURE_SERVER = "app.edgeless.notes.CONFIGURE_SERVER";
    private static final String PREFS_NAME = "edgeless_prefs";
    private static final String PREF_SERVER_ORIGIN = "server_origin";
    private static final String PREF_IMG_DOMAIN = "img_domain";
    private static final String LOCAL_SETUP_ORIGIN = "https://localhost";
    private static final String BRIDGE_NAME = "edgelessNative";
    private static final int BACK_TIMEOUT_MS = 180;
    private static final int MAX_REQUEST_CHARS = 1_410_000;
    private static final Pattern HOST_PATTERN = Pattern.compile("^[a-z0-9-]+(?:\\.[a-z0-9-]+)*$");
    private static final Pattern HEX_COLOR_PATTERN = Pattern.compile("^#[0-9a-fA-F]{6}$");
    private static final String PREF_THEME_DARK = "theme_dark";
    private static final String PREF_THEME_BG = "theme_bg";

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ShareLedger shares;
    private ExportSessions exports;
    private volatile JavaScriptReplyProxy activeReplyProxy;
    private volatile boolean destroyed;
    private boolean listenerAttached;
    private OnBackPressedCallback backCallback;
    private String pendingBackId;
    private String activeOrigin = "";
    private boolean setupMode;
    private volatile float insetTopCss;
    private volatile float insetBottomCss;
    private volatile float insetLeftCss;
    private volatile float insetRightCss;
    private volatile boolean darkTheme;
    private volatile String themeBgHex = "";
    private static final AtomicBoolean UPDATE_BUSY = new AtomicBoolean();
    private static final String STATE_PENDING_APK = "pendingInstallApk";
    private static final String STATE_INSTALLER_OPEN = "updateInstallerOpen";
    private File pendingInstallApk;
    private boolean updateInstallerOpen;
    private Consumer<String> updateReply;
    private Consumer<Boolean> pendingStorageRequest;
    private final ActivityResultLauncher<String> requestStorage = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(), granted -> {
                Consumer<Boolean> callback = pendingStorageRequest;
                pendingStorageRequest = null;
                if (callback != null && !destroyed) callback.accept(granted);
            });
    private final ActivityResultLauncher<Intent> requestInstallPermission = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), result -> {
                File apk = pendingInstallApk;
                pendingInstallApk = null;
                if (destroyed || apk == null) return;
                if (apk.exists() && (Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                        getPackageManager().canRequestPackageInstalls())) {
                    launchApkInstaller(apk);
                } else {
                    finishUpdateHandoff("未授予「安装未知应用」权限，请授权后重试。");
                }
            });
    private final ActivityResultLauncher<Intent> requestApkInstall = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), result -> {
                updateInstallerOpen = false;
                UPDATE_BUSY.set(false);
            });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        if (savedInstanceState != null) {
            String apk = savedInstanceState.getString(STATE_PENDING_APK);
            if (apk != null) pendingInstallApk = new File(apk);
            updateInstallerOpen = savedInstanceState.getBoolean(STATE_INSTALLER_OPEN);
            if (pendingInstallApk != null || updateInstallerOpen) UPDATE_BUSY.set(true);
        }
        shares = new ShareLedger(this);
        exports = new ExportSessions(this);
        ioExecutor.execute(() -> {
            try {
                shares.prune();
                if (!UPDATE_BUSY.get()) AppUpdater.pruneOldUpdates(getCacheDir());
            } catch (Exception e) {
                Log.w(TAG, "Could not load and prune startup caches.");
            }
        });
        setupMode = isConfigureIntent(getIntent()) && BuildConfig.APP_ORIGIN.isEmpty();
        darkTheme = !setupMode && prefs().getBoolean(PREF_THEME_DARK, false);
        String savedBg = setupMode ? "" : prefs().getString(PREF_THEME_BG, "");
        themeBgHex = savedBg != null && HEX_COLOR_PATTERN.matcher(savedBg).matches() ? savedBg : "";
        configureRuntimeServer();
        super.onCreate(savedInstanceState);
        configureSystemBars();
        configureBackNavigation();
    }

    private boolean isConfigureIntent(Intent intent) {
        return intent != null && ACTION_CONFIGURE_SERVER.equals(intent.getAction());
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
    }

    private String savedServerOrigin() {
        if (!BuildConfig.APP_ORIGIN.isEmpty()) return BuildConfig.APP_ORIGIN;
        String stored = prefs().getString(PREF_SERVER_ORIGIN, "");
        return normalizeOrigin(stored, BuildConfig.DEBUG);
    }

    private String savedImgDomain() {
        String stored = prefs().getString(PREF_IMG_DOMAIN, "");
        return normalizeHost(stored);
    }

    private void configureRuntimeServer() {
        activeOrigin = setupMode ? "" : savedServerOrigin();
        if (activeOrigin.isEmpty() || !BuildConfig.APP_ORIGIN.isEmpty()) {
            this.config = null;
            return;
        }
        try {
            Uri parsed = Uri.parse(activeOrigin);
            String host = parsed.getHost();
            LinkedHashSet<String> allow = new LinkedHashSet<>();
            if (host != null && !host.isEmpty()) allow.add(host);
            String imgHost = savedImgDomain();
            if (!imgHost.isEmpty()) allow.add(imgHost);

            JSONObject plugins = new JSONObject();
            JSONObject systemBars = new JSONObject();
            systemBars.put("insetsHandling", "disable");
            systemBars.put("style", "LIGHT");
            plugins.put("SystemBars", systemBars);

            this.config = new CapConfig.Builder(this)
                    .setServerUrl(activeOrigin)
                    .setAllowNavigation(allow.toArray(new String[0]))
                    .setErrorPath("offline.html")
                    .setBackgroundColor("#F7F7F4")
                    .setAllowMixedContent(false)
                    .setCaptureInput(false)
                    .setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
                    .setPluginsConfiguration(plugins)
                    .create();
        } catch (Exception e) {
            Log.w(TAG, "Could not apply saved server config, falling back to setup screen.");
            activeOrigin = "";
            this.config = null;
        }
    }

    @Override
    protected void load() {
        // Register before Capacitor starts the first navigation so the initial document gets the object.
        WebView webView = findViewById(com.getcapacitor.android.R.id.webview);
        if (webView != null) {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                WebSettingsCompat.setAlgorithmicDarkeningAllowed(webView.getSettings(), false);
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                Set<String> allowedOrigins = new HashSet<>();
                allowedOrigins.add(LOCAL_SETUP_ORIGIN);
                if (!activeOrigin.isEmpty()) allowedOrigins.add(activeOrigin);
                WebViewCompat.addWebMessageListener(webView, BRIDGE_NAME, allowedOrigins, this::onPostMessage);
                listenerAttached = true;
                bridgeBuilder.addWebViewListener(new WebViewListener() {
                    @Override
                    public void onPageStarted(WebView view) {
                        activeReplyProxy = null;
                        pendingBackId = null;
                    }

                    @Override
                    public void onPageLoaded(WebView view) {
                        pushInsetsToWebView(view);
                    }
                });
            }
            webView.setDownloadListener((url, agent, disposition, mime, length) -> {
                if (!URLUtil.isNetworkUrl(url)) return;
                withDownloadAccess(granted -> {
                    if (granted) downloadLink(webView, url, agent, disposition, mime);
                    else showToast("请允许存储权限后重试。");
                });
            });
        }
        super.load();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        if (intent == null) return;
        if (isConfigureIntent(intent) && BuildConfig.APP_ORIGIN.isEmpty()) {
            super.onNewIntent(intent);
            setIntent(intent);
            // BridgeActivity.load() also dispatches the initial shortcut intent.
            if (!setupMode) restartIntoApp(true);
            return;
        }
        if (intent.getBooleanExtra(EXTRA_HANDLED, false)) return;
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
    public void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (pendingInstallApk != null) outState.putString(STATE_PENDING_APK, pendingInstallApk.getAbsolutePath());
        outState.putBoolean(STATE_INSTALLER_OPEN, updateInstallerOpen);
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        activeReplyProxy = null;
        pendingBackId = null;
        mainHandler.removeCallbacksAndMessages(null);
        updateReply = null;
        if (isFinishing() && (pendingInstallApk != null || updateInstallerOpen)) UPDATE_BUSY.set(false);
        WebView webView = webView();
        if (listenerAttached && webView != null) WebViewCompat.removeWebMessageListener(webView, BRIDGE_NAME);
        ioExecutor.execute(exports::abortAll);
        ioExecutor.shutdown();
        super.onDestroy();
    }

    private void onPostMessage(WebView view, WebMessageCompat message, Uri sourceOrigin,
            boolean isMainFrame, JavaScriptReplyProxy replyProxy) {
        if (!isMainFrame || destroyed) return;
        String origin = sourceOrigin.toString();
        boolean fromLocalSetup = LOCAL_SETUP_ORIGIN.equals(origin);
        boolean fromAppOrigin = !activeOrigin.isEmpty() && activeOrigin.equals(origin);
        if (!fromLocalSetup && !fromAppOrigin) return;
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

        String action;
        try {
            action = requiredString(request, "action");
        } catch (IllegalArgumentException e) {
            reply(replyProxy, reqId, null, e.getMessage());
            return;
        }

        if (fromLocalSetup) {
            ioExecutor.execute(() -> {
                if (destroyed) return;
                try {
                    JSONObject data = handleSetupRequest(action, request);
                    mainHandler.post(() -> reply(replyProxy, reqId, data, null));
                } catch (IllegalArgumentException e) {
                    mainHandler.post(() -> reply(replyProxy, reqId, null, e.getMessage()));
                } catch (Exception e) {
                    Log.w(TAG, "Setup bridge operation failed.");
                    mainHandler.post(() -> reply(replyProxy, reqId, null, "服务器配置保存失败，请重试。"));
                }
            });
            return;
        }

        activeReplyProxy = replyProxy;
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

        if ("downloadBackup".equals(action) || "beginExport".equals(action)) {
            withDownloadAccess(granted -> {
                if (!granted) {
                    reply(replyProxy, reqId, null, "请允许存储权限后重试。");
                } else if ("downloadBackup".equals(action)) {
                    // One authenticated GET. Avoid a blob URL, a second archive request and the canvas size limit.
                    String name = "edgeless-backup-" + System.currentTimeMillis() + ".tar.gz";
                    boolean queued = enqueueHttpDownload(activeOrigin + "/api/backup/download",
                            view.getSettings().getUserAgentString(), name, "application/gzip");
                    reply(replyProxy, reqId, new JSONObject(), queued ? null : "无法启动下载。");
                } else {
                    dispatchRequest(action, request, replyProxy, reqId);
                }
            });
            return;
        }
        dispatchRequest(action, request, replyProxy, reqId);
    }

    private void dispatchRequest(String action, JSONObject request, JavaScriptReplyProxy replyProxy, String reqId) {
        if ("installAppUpdate".equals(action)) {
            beginAppUpdate(request, replyProxy, reqId);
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

    private void beginAppUpdate(JSONObject request, JavaScriptReplyProxy proxy, String reqId) {
        if (!UPDATE_BUSY.compareAndSet(false, true)) {
            reply(proxy, reqId, null, "正在处理更新，请稍候。");
            return;
        }
        updateReply = error -> {
            JSONObject result = null;
            if (error == null) {
                result = new JSONObject();
                try {
                    result.put("started", true);
                } catch (JSONException impossible) {
                    throw new IllegalStateException(impossible);
                }
            }
            reply(proxy, reqId, result, error);
        };
        ioExecutor.execute(() -> {
            if (destroyed) {
                UPDATE_BUSY.set(false);
                return;
            }
            try {
                File apk = AppUpdater.downloadApk(getCacheDir(), requiredString(request, "downloadUrl"),
                        BuildConfig.VERSION_NAME, this::validateUpdateArchive,
                        (percent, downloaded, total) ->
                                mainHandler.post(() -> sendUpdateProgress(reqId, percent, downloaded, total)));
                runOnUiThread(() -> startApkInstallFlow(apk));
            } catch (Exception e) {
                String msg = e.getMessage();
                String error = msg != null && msg.codePoints().anyMatch(cp -> cp >= 0x4E00 && cp <= 0x9FFF)
                        ? msg : "下载更新包失败，请检查网络后重试。";
                runOnUiThread(() -> finishUpdateHandoff(error));
            }
        });
    }

    private void validateUpdateArchive(File apk) {
        PackageInfo archive = getPackageManager().getPackageArchiveInfo(apk.getAbsolutePath(), 0);
        if (archive == null || !getPackageName().equals(archive.packageName)) {
            throw new IllegalArgumentException("下载文件不是有效的 Edgeless 安装包。");
        }
        if (PackageInfoCompat.getLongVersionCode(archive) <= BuildConfig.VERSION_CODE) {
            throw new IllegalArgumentException("安装包版本未高于当前版本。");
        }
    }

    private JSONObject handleSetupRequest(String action, JSONObject request) throws Exception {
        switch (action) {
            case "getSystemInsets":
                return currentInsetsJson();
            case "getServerConfig":
                return new JSONObject()
                        .put("serverUrl", savedServerOrigin())
                        .put("imgDomain", savedImgDomain())
                        .put("pinned", !BuildConfig.APP_ORIGIN.isEmpty())
                        .put("debug", BuildConfig.DEBUG);
            case "setServerConfig": {
                if (!BuildConfig.APP_ORIGIN.isEmpty()) {
                    throw new IllegalArgumentException("此安装包已锁定服务器地址，无法修改。");
                }
                String rawUrl = requiredString(request, "serverUrl");
                String normalized = normalizeOrigin(rawUrl, BuildConfig.DEBUG);
                if (normalized.isEmpty()) {
                    throw new IllegalArgumentException(BuildConfig.DEBUG
                            ? "请输入有效的 http:// 或 https:// 服务器地址。"
                            : "请输入有效的 HTTPS 服务器地址（例如 https://note.example.com）。");
                }
                String rawImg = request.optString("imgDomain", "").trim();
                String normalizedImg = rawImg.isEmpty() ? "" : normalizeHost(rawImg);
                if (!rawImg.isEmpty() && normalizedImg.isEmpty()) {
                    throw new IllegalArgumentException("图床域名格式不正确（仅填写域名主机名，例如 img.example.com）。");
                }
                boolean verify = request.optBoolean("verify", true);
                if (verify) {
                    probeServerHealth(normalized);
                }
                prefs().edit()
                        .putString(PREF_SERVER_ORIGIN, normalized)
                        .putString(PREF_IMG_DOMAIN, normalizedImg)
                        .apply();
                mainHandler.postDelayed(() -> restartIntoApp(false), 120);
                return new JSONObject().put("serverUrl", normalized).put("imgDomain", normalizedImg);
            }
            case "retryServer":
                if (activeOrigin.isEmpty()) throw new IllegalArgumentException("尚未配置服务器。");
                mainHandler.postDelayed(() -> restartIntoApp(false), 80);
                return new JSONObject();
            case "openServerSetup":
                if (!BuildConfig.APP_ORIGIN.isEmpty()) {
                    throw new IllegalArgumentException("此安装包已锁定服务器地址。");
                }
                mainHandler.postDelayed(() -> restartIntoApp(true), 80);
                return new JSONObject();
            case "clearServerConfig":
                if (!BuildConfig.APP_ORIGIN.isEmpty()) {
                    throw new IllegalArgumentException("此安装包已锁定服务器地址。");
                }
                prefs().edit().remove(PREF_SERVER_ORIGIN).remove(PREF_IMG_DOMAIN).apply();
                mainHandler.postDelayed(() -> restartIntoApp(true), 80);
                return new JSONObject();
            default:
                throw new IllegalArgumentException("Unknown setup action.");
        }
    }

    private void probeServerHealth(String origin) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(origin + "/healthz");
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(6000);
            connection.setInstanceFollowRedirects(false);
            int code = connection.getResponseCode();
            if (code != 200) {
                throw new IllegalArgumentException("服务器连通性检测失败（HTTP " + code + "），请确认地址正确。");
            }
        } catch (IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalArgumentException("无法连接到 " + origin + "，请检查网络、HTTPS 证书或服务器状态。");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void restartIntoApp(boolean openSetup) {
        if (destroyed) return;
        Intent next = new Intent(this, MainActivity.class);
        if (openSetup) next.setAction(ACTION_CONFIGURE_SERVER);
        next.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        startActivity(next);
        finish();
    }

    private static String normalizeOrigin(String raw, boolean allowHttp) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        if (!trimmed.contains("://")) trimmed = "https://" + trimmed;
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (c <= 0x20 || c == '\\' || c == '@' || c == '?' || c == '#') return "";
        }
        try {
            URI uri = URI.create(trimmed);
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            if (!"https".equals(scheme) && !(allowHttp && "http".equals(scheme))) return "";
            if (uri.getRawUserInfo() != null) return "";
            String host = uri.getHost();
            if (host == null || host.isEmpty()) return "";
            int port = uri.getPort();
            boolean defaultPort = ("https".equals(scheme) && port == 443) || ("http".equals(scheme) && port == 80);
            return port > 0 && !defaultPort
                    ? scheme + "://" + host.toLowerCase(Locale.ROOT) + ":" + port
                    : scheme + "://" + host.toLowerCase(Locale.ROOT);
        } catch (IllegalArgumentException e) {
            return "";
        }
    }

    private static String normalizeHost(String raw) {
        if (raw == null) return "";
        String value = raw.trim().toLowerCase(Locale.ROOT);
        if (value.isEmpty()) return "";
        if (value.startsWith("https://")) value = value.substring(8);
        else if (value.startsWith("http://")) value = value.substring(7);
        int slash = value.indexOf('/');
        if (slash >= 0) value = value.substring(0, slash);
        return HOST_PATTERN.matcher(value).matches() ? value : "";
    }

    private JSONObject handleRequest(String action, JSONObject request) throws Exception {
        switch (action) {
            case "getSystemInsets":
                return currentInsetsJson();
            case "setThemeAppearance": {
                boolean dark = request.optBoolean("dark", false);
                String bg = request.optString("backgroundColor", "").trim();
                String safeBg = HEX_COLOR_PATTERN.matcher(bg).matches() ? bg : "";
                darkTheme = dark;
                themeBgHex = safeBg;
                prefs().edit()
                        .putBoolean(PREF_THEME_DARK, dark)
                        .putString(PREF_THEME_BG, safeBg)
                        .apply();
                mainHandler.post(this::applyBarAppearance);
                return new JSONObject();
            }
            case "getAppInfo":
                return new JSONObject()
                        .put("versionName", BuildConfig.VERSION_NAME)
                        .put("versionCode", BuildConfig.VERSION_CODE)
                        .put("serverUrl", savedServerOrigin())
                        .put("pinned", !BuildConfig.APP_ORIGIN.isEmpty())
                        .put("releasesUrl", AppUpdater.releasesPageUrl());
            case "checkAppUpdate":
                try {
                    return AppUpdater.checkUpdate(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE);
                } catch (IllegalArgumentException e) {
                    throw e;
                } catch (Exception e) {
                    String msg = e.getMessage();
                    throw new IllegalArgumentException(
                            msg != null && !msg.isEmpty() && msg.codePoints().anyMatch(cp -> cp >= 0x4E00 && cp <= 0x9FFF)
                                    ? msg
                                    : "无法连接 GitHub 检查更新，请检查网络后重试。");
                }
            case "openExternalUrl": {
                String url = requiredString(request, "url");
                if (!url.startsWith("https://github.com/JHua07/edgeless")) {
                    throw new IllegalArgumentException("不允许打开外部链接。");
                }
                mainHandler.post(() -> {
                    if (destroyed) return;
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (RuntimeException e) {
                        showToast("无法打开浏览器。");
                    }
                });
                return new JSONObject();
            }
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
            case "openServerSetup":
                if (!BuildConfig.APP_ORIGIN.isEmpty()) {
                    throw new IllegalArgumentException("此安装包已锁定服务器地址。");
                }
                mainHandler.postDelayed(() -> restartIntoApp(true), 80);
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

    private void sendUpdateProgress(String reqId, int percent, long downloadedBytes, long totalBytes) {
        JavaScriptReplyProxy proxy = activeReplyProxy;
        if (destroyed || proxy == null) return;
        try {
            JSONObject message = new JSONObject()
                    .put("event", "update-progress")
                    .put("reqId", reqId)
                    .put("percent", percent)
                    .put("downloadedBytes", downloadedBytes)
                    .put("totalBytes", totalBytes);
            proxy.postMessage(message.toString());
        } catch (JSONException | RuntimeException ignored) {
            // Non-fatal progress event failure.
        }
    }

    private void startApkInstallFlow(File apk) {
        if (destroyed || !apk.exists()) {
            finishUpdateHandoff("更新包已不可用，请重试。");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
            pendingInstallApk = apk;
            showToast("请先开启「允许安装未知应用」权限");
            Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName()));
            try {
                requestInstallPermission.launch(intent);
            } catch (RuntimeException e) {
                pendingInstallApk = null;
                finishUpdateHandoff("无法打开安装权限设置，请手动开启后重试。");
            }
            return;
        }
        launchApkInstaller(apk);
    }

    private void launchApkInstaller(File apk) {
        try {
            Uri apkUri = FileProvider.getUriForFile(this, BuildConfig.APPLICATION_ID + ".fileprovider", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.putExtra(Intent.EXTRA_RETURN_RESULT, true);
            updateInstallerOpen = true;
            requestApkInstall.launch(intent);
            finishUpdateHandoff(null);
        } catch (RuntimeException e) {
            updateInstallerOpen = false;
            Log.w(TAG, "Could not launch system package installer.");
            finishUpdateHandoff("无法启动系统安装器，请重试。");
        }
    }

    private void finishUpdateHandoff(String error) {
        if (error != null) UPDATE_BUSY.set(false);
        Consumer<String> callback = updateReply;
        updateReply = null;
        if (callback != null) callback.accept(error);
        else if (!destroyed && error != null) showToast(error);
    }

    private JSONObject currentInsetsJson() throws JSONException {
        return new JSONObject()
                .put("top", insetTopCss)
                .put("bottom", insetBottomCss)
                .put("left", insetLeftCss)
                .put("right", insetRightCss);
    }

    private void pushInsetsToWebView(WebView view) {
        if (destroyed || view == null) return;
        String js = String.format(Locale.US,
                "(function(){var r=document.documentElement.style;"
                        + "r.setProperty('--edgeless-inset-top','%.1fpx');"
                        + "r.setProperty('--edgeless-inset-bottom','%.1fpx');"
                        + "r.setProperty('--edgeless-inset-left','%.1fpx');"
                        + "r.setProperty('--edgeless-inset-right','%.1fpx');})();",
                insetTopCss, insetBottomCss, insetLeftCss, insetRightCss);
        mainHandler.post(() -> {
            if (!destroyed) view.evaluateJavascript(js, null);
        });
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
        applyBarAppearance();

        WebView webView = webView();
        if (webView == null || !(webView.getParent() instanceof View container)) return;
        // True edge-to-edge immersive mode: WebView fills behind transparent status & gesture bars,
        // while exact systemBars + cutout insets are passed as CSS variables and IME pads the host.
        applyContainerBackground(container);
        ViewCompat.setOnApplyWindowInsetsListener(container, (view, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            float density = Math.max(1f, getResources().getDisplayMetrics().density);
            boolean imeVisible = ime.bottom > bars.bottom;
            insetTopCss = bars.top / density;
            insetBottomCss = imeVisible ? 0f : bars.bottom / density;
            insetLeftCss = bars.left / density;
            insetRightCss = bars.right / density;
            view.setPadding(0, 0, 0, imeVisible ? ime.bottom : 0);
            pushInsetsToWebView(webView);
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(container);
    }

    private void applyContainerBackground(View container) {
        if (!themeBgHex.isEmpty()) {
            try {
                container.setBackgroundColor(Color.parseColor(themeBgHex));
                return;
            } catch (IllegalArgumentException ignored) {
                // Fall back to default resource.
            }
        }
        container.setBackgroundResource(R.color.edgeless_bg);
    }

    private void applyBarAppearance() {
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        boolean lightIcons = !darkTheme;
        controller.setAppearanceLightStatusBars(lightIcons);
        controller.setAppearanceLightNavigationBars(lightIcons);
        WebView webView = webView();
        if (webView != null && webView.getParent() instanceof View container) {
            applyContainerBackground(container);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        applyBarAppearance();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyBarAppearance();
    }

    @Override
    public void onPause() {
        super.onPause();
        if (webView() != null) ioExecutor.execute(() -> CookieManager.getInstance().flush());
    }

    private void withDownloadAccess(Consumer<Boolean> callback) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ||
                checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) {
            callback.accept(true);
        } else if (pendingStorageRequest != null) {
            callback.accept(false);
        } else {
            pendingStorageRequest = callback;
            requestStorage.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE);
        }
    }

    private void downloadLink(WebView view, String url, String agent, String disposition, String mime) {
        String fallback = URLUtil.guessFileName(url, disposition, mime);
        if (activeOrigin.isEmpty() || !url.startsWith(activeOrigin + "/api/assets/")) {
            enqueueHttpDownload(url, agent, fallback, mime);
            return;
        }
        // The asset endpoint sends only "attachment". WebView drops the anchor's
        // download attribute, so URLUtil would name every attachment "content.*".
        String lookup = "Array.from(document.links).find(a => a.download && a.href === "
                + JSONObject.quote(url) + ")?.download";
        view.evaluateJavascript(lookup, result -> {
            if (destroyed) return;
            String name = fallback;
            try {
                Object value = new JSONTokener(result == null ? "null" : result).nextValue();
                if (value instanceof String suggested) name = ExportSessions.safeName(suggested);
            } catch (JSONException | IllegalArgumentException ignored) {
                // Use the URL-derived name when the link is missing or invalid.
            }
            enqueueHttpDownload(url, agent, name, mime);
        });
    }

    private boolean enqueueHttpDownload(String url, String userAgent, String name, String mimeType) {
        Uri uri = Uri.parse(url);
        if (!"https".equals(uri.getScheme()) && !"http".equals(uri.getScheme())) return false;
        try {
            DownloadManager.Request request = new DownloadManager.Request(uri);
            String fileName = ExportSessions.safeName(name);
            if (!activeOrigin.isEmpty() && activeOrigin.equals(uri.getScheme() + "://" + uri.getEncodedAuthority())) {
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
            return true;
        } catch (RuntimeException e) {
            showToast("无法启动下载，请重试。");
            return false;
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
