package app.edgeless.notes;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

final class AppUpdater {
    private static final String RELEASES_API = "https://api.github.com/repos/JHua07/edgeless/releases?per_page=15";
    private static final String RELEASES_PAGE = "https://github.com/JHua07/edgeless/releases";
    private static final String ALLOWED_DOWNLOAD_PREFIX = "https://github.com/JHua07/edgeless/releases/download/";
    private static final String TAG_PREFIX = "android-v";
    private static final int CONNECT_TIMEOUT_MS = 10_000;
    private static final int READ_TIMEOUT_MS = 15_000;
    private static final int MAX_REDIRECTS = 5;
    private static final long MAX_APK_BYTES = 120L * 1024L * 1024L;

    interface ProgressListener {
        void onProgress(int percent, long downloadedBytes, long totalBytes);
    }

    interface ArchiveValidator {
        void validate(File archive) throws Exception;
    }

    private AppUpdater() {}

    static String releasesPageUrl() {
        return RELEASES_PAGE;
    }

    static void pruneOldUpdates(File cacheDir) {
        File dir = new File(cacheDir, "updates");
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (file.isFile()) {
                // Best-effort cleanup of previously downloaded installer APKs.
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        }
    }

    static JSONObject checkUpdate(String currentVersion, int currentVersionCode) throws Exception {
        try {
            return checkUpdateViaApi(currentVersion, currentVersionCode);
        } catch (IOException apiError) {
            JSONObject fallback = checkUpdateViaLatestRedirect(currentVersion, currentVersionCode);
            if (fallback != null) return fallback;
            throw apiError;
        }
    }

    private static JSONObject checkUpdateViaLatestRedirect(String currentVersion, int currentVersionCode) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(RELEASES_PAGE + "/latest").openConnection();
            conn.setRequestMethod("HEAD");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("User-Agent", "Edgeless-Android/" + currentVersion);
            int code = conn.getResponseCode();
            if (code != 301 && code != 302) return null;
            String location = conn.getHeaderField("Location");
            if (location == null) return null;
            int idx = location.lastIndexOf("/releases/tag/");
            if (idx < 0) return null;
            String tag = location.substring(idx + "/releases/tag/".length()).trim();
            if (!tag.startsWith(TAG_PREFIX)) return null;
            String latestVersion = tag.substring(TAG_PREFIX.length());
            if (!isStableVersion(latestVersion)) return null;
            boolean hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
            String assetName = "edgeless-v" + latestVersion + "-android.apk";
            String downloadUrl = ALLOWED_DOWNLOAD_PREFIX + tag + "/" + assetName;
            if (hasUpdate) {
                HttpURLConnection asset = openTrustedConnection(downloadUrl, currentVersion, true, "HEAD");
                try {
                    if (asset.getResponseCode() != 200) return null;
                } finally {
                    asset.disconnect();
                }
            }
            return new JSONObject()
                    .put("currentVersion", currentVersion)
                    .put("currentVersionCode", currentVersionCode)
                    .put("releasesUrl", RELEASES_PAGE)
                    .put("hasUpdate", hasUpdate)
                    .put("latestVersion", latestVersion)
                    .put("tagName", tag)
                    .put("releaseName", "Edgeless Android v" + latestVersion)
                    .put("releaseNotes", "")
                    .put("releaseUrl", RELEASES_PAGE + "/tag/" + tag)
                    .put("assetName", assetName)
                    .put("assetSize", 0)
                    .put("downloadUrl", downloadUrl);
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static JSONObject checkUpdateViaApi(String currentVersion, int currentVersionCode) throws Exception {
        String rawJson = fetchText(RELEASES_API, currentVersion);
        JSONArray releases = new JSONArray(rawJson);
        JSONObject bestRelease = null;
        JSONObject bestAsset = null;
        String bestVersion = null;

        for (int i = 0; i < releases.length(); i++) {
            JSONObject release = releases.optJSONObject(i);
            if (release == null || release.optBoolean("draft", false) || release.optBoolean("prerelease", false)) continue;
            String tag = release.optString("tag_name", "").trim();
            if (!tag.startsWith(TAG_PREFIX)) continue;
            String candidateVersion = tag.substring(TAG_PREFIX.length());
            if (!isStableVersion(candidateVersion)) continue;

            JSONArray assets = release.optJSONArray("assets");
            JSONObject apkAsset = findApkAsset(assets);
            if (apkAsset == null) continue;

            if (bestVersion == null || compareVersions(candidateVersion, bestVersion) > 0) {
                bestVersion = candidateVersion;
                bestRelease = release;
                bestAsset = apkAsset;
            }
        }

        JSONObject result = new JSONObject()
                .put("currentVersion", currentVersion)
                .put("currentVersionCode", currentVersionCode)
                .put("releasesUrl", RELEASES_PAGE);

        if (bestRelease == null || bestAsset == null || bestVersion == null) {
            return result.put("hasUpdate", false);
        }

        boolean hasUpdate = compareVersions(bestVersion, currentVersion) > 0;
        return result
                .put("hasUpdate", hasUpdate)
                .put("latestVersion", bestVersion)
                .put("tagName", bestRelease.optString("tag_name", ""))
                .put("releaseName", bestRelease.optString("name", bestVersion))
                .put("releaseNotes", bestRelease.optString("body", ""))
                .put("publishedAt", bestRelease.optString("published_at", ""))
                .put("releaseUrl", bestRelease.optString("html_url", RELEASES_PAGE))
                .put("assetName", bestAsset.optString("name", "edgeless-update.apk"))
                .put("assetSize", bestAsset.optLong("size", 0))
                .put("downloadUrl", bestAsset.optString("browser_download_url", ""));
    }

    static File downloadApk(File cacheDir, String downloadUrl, String currentVersion,
                            ArchiveValidator validator, ProgressListener listener)
            throws Exception {
        if (downloadUrl == null || !downloadUrl.startsWith(ALLOWED_DOWNLOAD_PREFIX) || !downloadUrl.endsWith(".apk")) {
            throw new IllegalArgumentException("仅允许从 Edgeless 官方 GitHub Release 下载更新包。");
        }

        File updatesDir = new File(cacheDir, "updates");
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            throw new IOException("无法创建更新缓存目录。");
        }
        HttpURLConnection conn = openTrustedConnection(downloadUrl, currentVersion, true, "GET");
        try {
            int code = conn.getResponseCode();
            if (code != 200) {
                throw new IOException("下载更新包失败（HTTP " + code + "）。");
            }
            try (InputStream in = new BufferedInputStream(conn.getInputStream())) {
                return storeApk(updatesDir, in, conn.getContentLengthLong(), validator, listener);
            }
        } finally {
            conn.disconnect();
        }
    }

    static File storeApk(File updatesDir, InputStream in, long totalBytes,
                         ArchiveValidator validator, ProgressListener listener) throws Exception {
        if (totalBytes == 0 || totalBytes > MAX_APK_BYTES) {
            throw new IOException("更新包体积异常，已中止下载。");
        }
        // PackageManager expects the archive filename to end in .apk.
        File partFile = File.createTempFile("edgeless-part-", ".apk", updatesDir);
        File targetFile = new File(updatesDir, "edgeless-update.apk");
        try {
            long downloaded = 0;
            int lastPercent = Integer.MIN_VALUE;
            long lastEmit = 0;
            byte[] buffer = new byte[32 * 1024];

            try (FileOutputStream out = new FileOutputStream(partFile)) {
                int read;
                while ((read = in.read(buffer)) != -1) {
                    downloaded += read;
                    if (downloaded > MAX_APK_BYTES) {
                        throw new IOException("更新包超过允许大小限制。");
                    }
                    if (totalBytes > 0 && downloaded > totalBytes) {
                        throw new IOException("更新包长度与服务器声明不符。");
                    }
                    out.write(buffer, 0, read);
                    if (listener != null) {
                        int percent = totalBytes > 0
                                ? (int) Math.min(99, (downloaded * 100L) / totalBytes)
                                : -1;
                        long now = System.currentTimeMillis();
                        if (lastPercent == Integer.MIN_VALUE ||
                                ((percent == -1 || percent != lastPercent) && now - lastEmit >= 120)) {
                            lastPercent = percent;
                            lastEmit = now;
                            listener.onProgress(percent, downloaded, totalBytes);
                        }
                    }
                }
                out.flush();
            }

            if (downloaded == 0 || (totalBytes > 0 && downloaded != totalBytes)) {
                throw new IOException("更新包下载不完整。");
            }
            validator.validate(partFile);
            if ((targetFile.exists() && !targetFile.delete()) || !partFile.renameTo(targetFile)) {
                throw new IOException("无法保存更新包文件。");
            }
            if (listener != null) {
                listener.onProgress(100, downloaded, totalBytes > 0 ? totalBytes : downloaded);
            }
            return targetFile;
        } finally {
            //noinspection ResultOfMethodCallIgnored
            partFile.delete();
        }
    }

    private static JSONObject findApkAsset(JSONArray assets) {
        if (assets == null) return null;
        for (int i = 0; i < assets.length(); i++) {
            JSONObject asset = assets.optJSONObject(i);
            if (asset == null) continue;
            String name = asset.optString("name", "").toLowerCase(Locale.ROOT);
            String url = asset.optString("browser_download_url", "");
            if (name.endsWith(".apk") && url.startsWith(ALLOWED_DOWNLOAD_PREFIX) && url.endsWith(".apk")) {
                return asset;
            }
        }
        return null;
    }

    private static String fetchText(String urlString, String currentVersion) throws Exception {
        HttpURLConnection conn = openTrustedConnection(urlString, currentVersion, false, "GET");
        try {
            int code = conn.getResponseCode();
            if (code != 200) {
                throw new IOException("检查更新失败（HTTP " + code + "）。");
            }
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[16 * 1024];
                int read;
                while ((read = in.read(buf)) != -1) {
                    out.write(buf, 0, read);
                    if (out.size() > 2 * 1024 * 1024) throw new IOException("更新响应过大。");
                }
                return out.toString(StandardCharsets.UTF_8.name());
            }
        } finally {
            conn.disconnect();
        }
    }

    private static HttpURLConnection openTrustedConnection(
            String startUrl, String currentVersion, boolean allowAssetRedirect, String method)
            throws IOException {
        String current = startUrl;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!isTrustedUrl(current, allowAssetRedirect && hop > 0)) {
                throw new IOException("拒绝访问不受信任的更新地址。");
            }
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setRequestMethod(method);
            if (allowAssetRedirect) conn.setRequestProperty("Accept-Encoding", "identity");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("User-Agent", "Edgeless-Android/" + currentVersion);
            if (!allowAssetRedirect) {
                conn.setRequestProperty("Accept", "application/vnd.github+json");
            }
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IOException("更新服务器返回无效重定向。");
                }
                current = URI.create(current).resolve(location).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("更新下载重定向次数过多。");
    }

    private static boolean isTrustedUrl(String url, boolean allowGithubContent) {
        try {
            URI uri = URI.create(url);
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
            if ("api.github.com".equals(host) || "github.com".equals(host)) return true;
            return allowGithubContent && (host.equals("githubusercontent.com") || host.endsWith(".githubusercontent.com"));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    static int compareVersions(String a, String b) {
        int[] pa = parseVersionParts(a);
        int[] pb = parseVersionParts(b);
        int len = Math.max(pa.length, pb.length);
        for (int i = 0; i < len; i++) {
            int va = i < pa.length ? pa[i] : 0;
            int vb = i < pb.length ? pb[i] : 0;
            if (va != vb) return Integer.compare(va, vb);
        }
        return 0;
    }

    static boolean isStableVersion(String version) {
        return version.matches("[0-9]+(?:\\.[0-9]+)*");
    }

    private static int[] parseVersionParts(String raw) {
        if (raw == null) return new int[]{0};
        String clean = raw.trim();
        if (clean.startsWith("v") || clean.startsWith("V")) clean = clean.substring(1);
        int dash = clean.indexOf('-');
        if (dash >= 0) clean = clean.substring(0, dash);
        String[] tokens = clean.split("\\.");
        int[] parts = new int[tokens.length];
        for (int i = 0; i < tokens.length; i++) {
            try {
                parts[i] = Integer.parseInt(tokens[i].replaceAll("[^0-9]", ""));
            } catch (NumberFormatException e) {
                parts[i] = 0;
            }
        }
        return parts;
    }
}
