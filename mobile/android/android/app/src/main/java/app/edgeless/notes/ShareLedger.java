package app.edgeless.notes;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Process;
import android.provider.OpenableColumns;
import android.system.Os;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

final class ShareLedger {
    private static final String TAG = "EdgelessShares";
    private static final Object LOCK = new Object();
    private static final long MAX_FILE_BYTES = 20L * 1024 * 1024;
    private static final long MAX_SHARE_BYTES = 50L * 1024 * 1024;
    private static final int MAX_SHARE_FILES = 10;
    private static final int MAX_CHUNK_BYTES = 512 * 1024;
    private static final long RETENTION_MS = TimeUnit.HOURS.toMillis(24);

    private final Context context;
    private final File directory;
    private final File ledger;

    ShareLedger(Context context) {
        this.context = context.getApplicationContext();
        directory = new File(context.getCacheDir(), "edgeless-share");
        ledger = new File(directory, "ledger.json");
    }

    void prune() throws Exception {
        synchronized (LOCK) {
            JSONObject shares = load();
            long cutoff = System.currentTimeMillis() - RETENTION_MS;
            boolean expired = false;
            Set<String> retained = new HashSet<>();
            Iterator<String> ids = shares.keys();
            while (ids.hasNext()) {
                JSONObject share = shares.getJSONObject(ids.next());
                if (share.getLong("createdAt") < cutoff) {
                    ids.remove();
                    expired = true;
                } else {
                    JSONArray files = share.getJSONArray("files");
                    for (int i = 0; i < files.length(); i++) {
                        retained.add(files.getJSONObject(i).getString("id"));
                    }
                }
            }
            if (expired) save(shares);
            File[] files = directory.listFiles();
            if (files == null) return;
            for (File file : files) {
                if (file.isFile() && !file.equals(ledger) && !retained.contains(file.getName())) {
                    delete(file);
                }
            }
        }
    }

    boolean record(String text, List<Uri> uris) throws Exception {
        synchronized (LOCK) {
            JSONObject shares = load();
            ensureDirectory();
            String shareId = UUID.randomUUID().toString();
            Set<File> copiedFiles = new HashSet<>();
            JSONArray files = new JSONArray();
            JSONArray rejected = new JSONArray();
            int skipped = 0;
            long totalBytes = 0;
            ContentResolver resolver = context.getContentResolver();

            try {
                for (Uri uri : uris) {
                    if (files.length() + rejected.length() >= MAX_SHARE_FILES || totalBytes >= MAX_SHARE_BYTES) {
                        skipped++;
                        continue;
                    }

                    // An exported share target must only read content explicitly granted to this app.
                    if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())
                            || context.checkUriPermission(uri, Process.myPid(), Process.myUid(),
                                    Intent.FLAG_GRANT_READ_URI_PERMISSION) != PackageManager.PERMISSION_GRANTED) {
                        rejected.put("edgeless-file");
                        continue;
                    }

                    String name = displayName(resolver, uri);
                    String fileId = UUID.randomUUID().toString();
                    File target = new File(directory, fileId);
                    long remaining = MAX_SHARE_BYTES - totalBytes;
                    String mime;
                    long size;
                    try {
                        mime = resolver.getType(uri);
                        size = copy(resolver, uri, target, Math.min(MAX_FILE_BYTES, remaining));
                    } catch (IOException | RuntimeException e) {
                        delete(target);
                        rejected.put(name);
                        continue;
                    }
                    if (size < 0) {
                        delete(target);
                        if (remaining < MAX_FILE_BYTES) {
                            skipped++;
                        } else {
                            rejected.put(name);
                        }
                        continue;
                    }

                    copiedFiles.add(target);
                    totalBytes += size;
                    files.put(new JSONObject()
                            .put("id", fileId)
                            .put("name", name)
                            .put("mime", mime == null || mime.isEmpty() ? "application/octet-stream" : mime)
                            .put("size", size));
                }

                if (text.isEmpty() && files.length() == 0 && rejected.length() == 0 && skipped == 0) return false;
                shares.put(shareId, new JSONObject()
                        .put("id", shareId)
                        .put("createdAt", System.currentTimeMillis())
                        .put("text", text)
                        .put("files", files)
                        .put("rejectedFiles", rejected)
                        .put("skippedFiles", skipped));
                save(shares);
                return true;
            } catch (Exception e) {
                for (File file : copiedFiles) delete(file);
                throw e;
            }
        }
    }

    JSONObject list() throws Exception {
        synchronized (LOCK) {
            JSONObject shares = load();
            JSONArray result = new JSONArray();
            Iterator<String> ids = shares.keys();
            while (ids.hasNext()) {
                JSONObject share = shares.getJSONObject(ids.next());
                share.remove("createdAt");
                result.put(share);
            }
            return new JSONObject().put("shares", result);
        }
    }

    JSONObject readChunk(String fileId, long offset, long requestedLength) throws Exception {
        synchronized (LOCK) {
            JSONObject shares = load();
            Iterator<String> ids = shares.keys();
            while (ids.hasNext()) {
                JSONArray files = shares.getJSONObject(ids.next()).getJSONArray("files");
                if (findFile(files, fileId) >= 0) {
                    return readFile(fileId, offset, requestedLength);
                }
            }
            throw new IllegalArgumentException("Unknown shared file.");
        }
    }

    private JSONObject readFile(String fileId, long offset, long requestedLength) throws Exception {
        try (RandomAccessFile input = new RandomAccessFile(file(fileId), "r")) {
            long size = input.length();
            if (offset < 0 || offset > size) throw new IllegalArgumentException("Invalid file offset.");
            int length = (int) Math.min(Math.min(MAX_CHUNK_BYTES, Math.max(1, requestedLength)), size - offset);
            byte[] bytes = new byte[length];
            input.seek(offset);
            input.readFully(bytes);
            return new JSONObject()
                    .put("chunkBase64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                    .put("offset", offset)
                    .put("readLength", length)
                    .put("totalSize", size)
                    .put("eof", offset + length == size);
        }
    }

    void ack(String shareId) throws Exception {
        synchronized (LOCK) {
            JSONObject shares = load();
            JSONObject share = (JSONObject) shares.remove(shareId);
            if (share == null) return;
            JSONArray files = share.getJSONArray("files");
            // Commit first so a failed ledger write leaves the share and its files available to retry.
            save(shares);
            for (int i = 0; i < files.length(); i++) {
                delete(file(files.getJSONObject(i).getString("id")));
            }
        }
    }

    void discardFile(String shareId, String fileId) throws Exception {
        synchronized (LOCK) {
            JSONObject shares = load();
            JSONObject share = shares.optJSONObject(shareId);
            if (share == null) return;
            JSONArray files = share.getJSONArray("files");
            int index = findFile(files, fileId);
            if (index < 0) return;
            files.remove(index);
            save(shares);
            delete(file(fileId));
        }
    }

    private static int findFile(JSONArray files, String fileId) throws JSONException {
        for (int i = 0; i < files.length(); i++) {
            if (fileId.equals(files.getJSONObject(i).getString("id"))) return i;
        }
        return -1;
    }

    private File file(String fileId) {
        if (!fileId.matches("[0-9a-f-]{36}")) throw new IllegalArgumentException("Invalid file ID.");
        return new File(directory, fileId);
    }

    private JSONObject load() throws IOException, JSONException {
        if (!ledger.exists()) return new JSONObject();
        try (InputStreamReader reader = new InputStreamReader(new FileInputStream(ledger), StandardCharsets.UTF_8)) {
            StringBuilder json = new StringBuilder();
            char[] chunk = new char[8192];
            int read;
            while ((read = reader.read(chunk)) != -1) json.append(chunk, 0, read);
            return new JSONObject(json.toString());
        }
    }

    private void save(JSONObject shares) throws Exception {
        ensureDirectory();
        File temp = new File(directory, "ledger.json.tmp");
        try {
            try (FileOutputStream output = new FileOutputStream(temp)) {
                output.write(shares.toString().getBytes(StandardCharsets.UTF_8));
                output.getFD().sync();
            }
            Os.rename(temp.getPath(), ledger.getPath());
        } finally {
            delete(temp);
        }
    }

    private void ensureDirectory() throws IOException {
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Share cache is unavailable.");
    }

    private static void delete(File file) {
        if (file.exists() && !file.delete()) Log.w(TAG, "Could not remove a cached share file.");
    }

    private static long copy(ContentResolver resolver, Uri uri, File target, long limit) throws IOException {
        try (InputStream input = resolver.openInputStream(uri)) {
            if (input == null) throw new IOException("Shared content is unavailable.");
            try (FileOutputStream output = new FileOutputStream(target)) {
                byte[] buffer = new byte[16 * 1024];
                long total = 0;
                int read;
                while ((read = input.read(buffer)) != -1) {
                    if (total + read > limit) return -1;
                    output.write(buffer, 0, read);
                    total += read;
                }
                output.getFD().sync();
                return total;
            }
        }
    }

    private static String displayName(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String name = cursor.getString(0);
                if (name != null && !name.trim().isEmpty()) return name;
            }
        } catch (RuntimeException ignored) {
            // Providers without display-name metadata still support streaming.
        }
        String segment = uri.getLastPathSegment();
        return segment == null || segment.isEmpty() ? "edgeless-file" : segment;
    }
}
