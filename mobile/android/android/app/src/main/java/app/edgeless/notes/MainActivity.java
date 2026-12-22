package app.edgeless.notes;

import android.app.DownloadManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedList;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends BridgeActivity {
    private static final long MAX_FILE_BYTES = 20L * 1024L * 1024L;
    private static final long MAX_TOTAL_BYTES = 50L * 1024L * 1024L;
    private static final int MAX_SHARE_FILES = 10;

    private final Queue<String> pendingShares = new LinkedList<>();
    private final Map<String, File> sharedFiles = new ConcurrentHashMap<>();
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private boolean bridgeAttached = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        configureSystemBars();
        configureBackNavigation();
        attachWebBridge();
        handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    @Override
    public void onStart() {
        super.onStart();
        attachWebBridge();
    }

    @Override
    public void onDestroy() {
        ioExecutor.shutdownNow();
        clearShareCache();
        super.onDestroy();
    }

    private void configureSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), true);
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(true);
            controller.setAppearanceLightNavigationBars(true);
        }
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            ViewCompat.setOnApplyWindowInsetsListener(webView, (view, insets) -> {
                androidx.core.graphics.Insets bars = insets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime()
                );
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
        }
    }

    private void configureBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });
    }

    private void attachWebBridge() {
        if (bridgeAttached || getBridge() == null || getBridge().getWebView() == null) {
            return;
        }
        bridgeAttached = true;
        WebView webView = getBridge().getWebView();
        webView.addJavascriptInterface(new EdgelessNativeBridge(), "EdgelessAndroid");
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            if (url == null || url.startsWith("blob:") || url.startsWith("data:")) {
                return;
            }
            enqueueHttpDownload(url, userAgent, contentDisposition, mimeType);
        });
    }

    private void enqueueHttpDownload(String url, String userAgent, String contentDisposition, String mimeType) {
        try {
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            String fileName = sanitizeFileName(URLUtil.guessFileName(url, contentDisposition, mimeType));
            String cookies = CookieManager.getInstance().getCookie(url);
            if (cookies != null && !cookies.isEmpty()) {
                request.addRequestHeader("Cookie", cookies);
            }
            if (userAgent != null && !userAgent.isEmpty()) {
                request.addRequestHeader("User-Agent", userAgent);
            }
            if (mimeType != null && !mimeType.isEmpty()) {
                request.setMimeType(mimeType);
            }
            request.setTitle(fileName);
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "Edgeless/" + fileName);
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (dm != null) {
                dm.enqueue(request);
                showToast("正在下载到 下载/Edgeless/" + fileName);
            }
        } catch (Exception e) {
            showToast("无法启动下载，请重试。");
        }
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) {
            return;
        }
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }

        final String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        final String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        final List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = getParcelableExtraCompat(intent, Intent.EXTRA_STREAM);
            if (single != null) {
                uris.add(single);
            }
        } else {
            ArrayList<Uri> multiple = getParcelableArrayListExtraCompat(intent, Intent.EXTRA_STREAM);
            if (multiple != null) {
                uris.addAll(multiple);
            }
        }

        ioExecutor.execute(() -> {
            try {
                JSONObject payload = new JSONObject();
                String shareId = UUID.randomUUID().toString();
                payload.put("id", shareId);

                StringBuilder combinedText = new StringBuilder();
                if (subject != null && !subject.trim().isEmpty()) {
                    combinedText.append(subject.trim());
                }
                if (text != null && !text.trim().isEmpty()) {
                    String trimmed = text.trim();
                    if (combinedText.length() > 0 && !trimmed.contains(combinedText.toString())) {
                        combinedText.append("\n");
                    }
                    if (!combinedText.toString().equals(trimmed)) {
                        combinedText.append(trimmed);
                    }
                }
                payload.put("text", combinedText.toString());

                JSONArray filesArray = new JSONArray();
                JSONArray rejectedFiles = new JSONArray();
                int skippedFiles = 0;
                long totalBytes = 0;

                File shareDir = new File(getCacheDir(), "edgeless-share");
                if (!shareDir.exists()) {
                    shareDir.mkdirs();
                }

                ContentResolver resolver = getContentResolver();
                for (Uri uri : uris) {
                    if (uri == null) continue;
                    if (filesArray.length() >= MAX_SHARE_FILES) {
                        skippedFiles++;
                        continue;
                    }
                    String name = queryDisplayName(resolver, uri);
                    String mime = resolver.getType(uri);
                    if (mime == null || mime.trim().isEmpty()) {
                        mime = "application/octet-stream";
                    }

                    String fileId = UUID.randomUUID().toString();
                    File tempFile = new File(shareDir, fileId);
                    long written = copyUriWithLimit(resolver, uri, tempFile, MAX_FILE_BYTES);
                    if (written < 0) {
                        tempFile.delete();
                        rejectedFiles.put(name);
                        continue;
                    }
                    if (totalBytes + written > MAX_TOTAL_BYTES) {
                        tempFile.delete();
                        skippedFiles++;
                        continue;
                    }
                    totalBytes += written;
                    sharedFiles.put(fileId, tempFile);

                    JSONObject fileMeta = new JSONObject();
                    fileMeta.put("id", fileId);
                    fileMeta.put("name", name);
                    fileMeta.put("mime", mime);
                    fileMeta.put("size", written);
                    filesArray.put(fileMeta);
                }

                payload.put("files", filesArray);
                payload.put("rejectedFiles", rejectedFiles);
                payload.put("skippedFiles", skippedFiles);

                if (combinedText.length() == 0 && filesArray.length() == 0 && rejectedFiles.length() == 0 && skippedFiles == 0) {
                    return;
                }

                synchronized (pendingShares) {
                    pendingShares.add(payload.toString());
                }
                notifyWebShareReady();
            } catch (Exception ignored) {
                showToast("无法读取分享内容。");
            }
        });
    }

    private void notifyWebShareReady() {
        runOnUiThread(() -> {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView != null) {
                webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('edgeless-native-share'))",
                        null
                );
            }
        });
    }

    private long copyUriWithLimit(ContentResolver resolver, Uri uri, File destination, long maxBytes) {
        try (InputStream in = resolver.openInputStream(uri);
             OutputStream out = new FileOutputStream(destination)) {
            if (in == null) return -1;
            byte[] buffer = new byte[16384];
            long total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > maxBytes) {
                    return -1;
                }
                out.write(buffer, 0, read);
            }
            return total;
        } catch (Exception e) {
            return -1;
        }
    }

    private String queryDisplayName(ContentResolver resolver, Uri uri) {
        String fallback = "shared-file";
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String value = cursor.getString(idx);
                    if (value != null && !value.trim().isEmpty()) {
                        return sanitizeFileName(value);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        String segment = uri.getLastPathSegment();
        return segment != null && !segment.trim().isEmpty() ? sanitizeFileName(segment) : fallback;
    }

    private void clearShareCache() {
        for (File file : sharedFiles.values()) {
            file.delete();
        }
        sharedFiles.clear();
        File shareDir = new File(getCacheDir(), "edgeless-share");
        File[] leftovers = shareDir.listFiles();
        if (leftovers != null) {
            for (File f : leftovers) {
                f.delete();
            }
        }
    }

    @SuppressWarnings("deprecation")
    private Uri getParcelableExtraCompat(Intent intent, String key) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(key, Uri.class);
        }
        return intent.getParcelableExtra(key);
    }

    @SuppressWarnings("deprecation")
    private ArrayList<Uri> getParcelableArrayListExtraCompat(Intent intent, String key) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableArrayListExtra(key, Uri.class);
        }
        return intent.getParcelableArrayListExtra(key);
    }

    private String sanitizeFileName(String raw) {
        String cleaned = raw == null ? "" : raw.replaceAll("[<>:\"/\\\\|?*\\x00-\\x1f]", "_").trim();
        return cleaned.isEmpty() ? "edgeless-file" : cleaned;
    }

    private void showToast(String message) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
    }

    private class EdgelessNativeBridge {
        @JavascriptInterface
        public String consumePendingShares() {
            JSONArray list = new JSONArray();
            synchronized (pendingShares) {
                while (!pendingShares.isEmpty()) {
                    try {
                        list.put(new JSONObject(pendingShares.poll()));
                    } catch (Exception ignored) {
                    }
                }
            }
            return list.toString();
        }

        @JavascriptInterface
        public String readSharedFileBase64(String fileId) {
            if (fileId == null) return "";
            File file = sharedFiles.remove(fileId);
            if (file == null || !file.exists()) return "";
            try (InputStream in = new FileInputStream(file);
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[16384];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                }
                return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
            } catch (Exception e) {
                return "";
            } finally {
                file.delete();
            }
        }

        @JavascriptInterface
        public void discardSharedFile(String fileId) {
            if (fileId == null) return;
            File file = sharedFiles.remove(fileId);
            if (file != null) {
                file.delete();
            }
        }

        @JavascriptInterface
        public boolean saveBase64File(String fileName, String mimeType, String base64Data) {
            if (base64Data == null || base64Data.isEmpty()) {
                return false;
            }
            String safeName = sanitizeFileName(fileName);
            String safeMime = (mimeType == null || mimeType.trim().isEmpty())
                    ? "application/octet-stream"
                    : mimeType.trim();
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, safeMime);
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Edgeless");
                    values.put(MediaStore.Downloads.IS_PENDING, 1);

                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) return false;
                        out.write(bytes);
                    }
                    values.clear();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    resolver.update(uri, values, null, null);
                } else {
                    File dir = new File(
                            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                            "Edgeless"
                    );
                    if (!dir.exists()) {
                        dir.mkdirs();
                    }
                    File target = new File(dir, safeName);
                    try (OutputStream out = new FileOutputStream(target)) {
                        out.write(bytes);
                    }
                }
                showToast("已保存到 下载/Edgeless/" + safeName);
                return true;
            } catch (Exception e) {
                showToast("保存文件失败，请重试。");
                return false;
            }
        }
    }
}
