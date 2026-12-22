package app.edgeless.notes;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.system.Os;
import android.util.Base64;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

// All methods run on the activity's single I/O executor.
final class ExportSessions {
    private static final String TAG = "EdgelessExport";
    private static final long MAX_TOTAL_BYTES = 50L * 1024 * 1024;
    private static final int MAX_CHUNK_BYTES = 1024 * 1024;
    private static final int MAX_BASE64_CHARS = ((MAX_CHUNK_BYTES + 2) / 3) * 4;
    private static final int MAX_OPEN_EXPORTS = 4;
    private static final Pattern INVALID_NAME = Pattern.compile("[/\\\\\\p{Cntrl}\u202A-\u202E\u2066-\u2069]");

    private final Context context;
    private final ContentResolver resolver;
    private final Map<String, Export> exports = new HashMap<>();

    ExportSessions(Context context) {
        this.context = context.getApplicationContext();
        resolver = context.getContentResolver();
    }

    String begin(String fileName, String mimeType, long totalSize) throws IOException {
        if (totalSize < 0 || totalSize > MAX_TOTAL_BYTES) {
            throw new IllegalArgumentException("Export size must be between 0 and 50 MiB.");
        }
        if (exports.size() >= MAX_OPEN_EXPORTS) throw new IllegalArgumentException("Too many open exports.");
        String name = safeName(fileName);
        if (!mimeType.matches("[\\w.+-]+/[\\w.+-]+")) throw new IllegalArgumentException("Invalid MIME type.");
        String id = UUID.randomUUID().toString();

        Uri uri = null;
        File partial = null;
        try {
            OutputStream output;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, name);
                values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Edgeless");
                values.put(MediaStore.Downloads.IS_PENDING, 1);
                uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new IOException("Could not create download.");
                output = resolver.openOutputStream(uri, "w");
                if (output == null) throw new IOException("Could not open download.");
            } else {
                if (context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        != PackageManager.PERMISSION_GRANTED) {
                    throw new IllegalArgumentException("Storage permission denied. Allow storage access in Settings.");
                }
                File directory = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Edgeless");
                if ((!directory.isDirectory() && !directory.mkdirs()) || !directory.canWrite()) {
                    throw new IllegalArgumentException("Download/Edgeless is not writable.");
                }
                partial = File.createTempFile(".edgeless-", ".pending", directory);
                output = new FileOutputStream(partial);
            }
            exports.put(id, new Export(name, totalSize, uri, partial, output));
            return id;
        } catch (IOException | RuntimeException e) {
            deletePartial(uri, partial);
            throw e;
        }
    }

    long write(String id, String encoded) throws IOException {
        Export export = requireExport(id);
        if (encoded.length() > MAX_BASE64_CHARS) throw new IllegalArgumentException("Export chunk exceeds 1 MiB.");
        byte[] chunk = Base64.decode(encoded, Base64.NO_WRAP);
        long written = export.written + chunk.length;
        if (chunk.length == 0 || chunk.length > MAX_CHUNK_BYTES) {
            throw new IllegalArgumentException("Export chunk must contain 1 byte to 1 MiB.");
        }
        if (written > export.totalSize || written > MAX_TOTAL_BYTES) {
            throw new IllegalArgumentException("Export exceeds its declared size.");
        }
        try {
            export.output.write(chunk);
            export.written = written;
            return written;
        } catch (IOException | RuntimeException e) {
            abort(id);
            throw e;
        }
    }

    String finish(String id) throws Exception {
        Export export = requireExport(id);
        if (export.written != export.totalSize) throw new IllegalArgumentException("Export is incomplete.");

        try {
            export.output.flush();
            export.output.close();
            String savedName;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && export.uri != null) {
                try (Cursor cursor = resolver.query(export.uri,
                        new String[] {MediaStore.Downloads.DISPLAY_NAME}, null, null, null)) {
                    savedName = cursor != null && cursor.moveToFirst() ? cursor.getString(0) : export.name;
                }
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                if (resolver.update(export.uri, values, null, null) != 1) {
                    throw new IOException("Could not publish download.");
                }
            } else {
                savedName = publishFile(export.partial, export.name);
            }
            exports.remove(id);
            return savedName;
        } catch (Exception e) {
            abort(id);
            throw e;
        }
    }

    boolean abort(String id) {
        Export export = exports.get(id);
        if (export == null) return true;
        try {
            export.output.close();
        } catch (IOException e) {
            Log.w(TAG, "Could not close pending export.");
        }
        if (!deletePartial(export.uri, export.partial)) return false;
        exports.remove(id);
        return true;
    }

    void abortAll() {
        for (String id : exports.keySet().toArray(new String[0])) abort(id);
    }

    private Export requireExport(String id) {
        Export export = exports.get(id);
        if (export == null) throw new IllegalArgumentException("Unknown export.");
        return export;
    }

    private boolean deletePartial(Uri uri, File file) {
        try {
            if (uri != null) resolver.delete(uri, null, null);
            if (file == null || !file.exists() || file.delete()) return true;
        } catch (RuntimeException ignored) {
            // The session remains available for another cleanup attempt.
        }
        Log.w(TAG, "Could not remove pending export.");
        return false;
    }

    private static String publishFile(File partial, String name) throws Exception {
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String extension = dot > 0 ? name.substring(dot) : "";
        for (int i = 0; i < 1000; i++) {
            String candidate = i == 0 ? name : stem + " (" + i + ")" + extension;
            File target = new File(partial.getParentFile(), candidate);
            if (!target.createNewFile()) continue;
            try {
                Os.rename(partial.getPath(), target.getPath());
                return candidate;
            } catch (Exception e) {
                if (!target.delete()) Log.w(TAG, "Could not remove reserved export filename.");
                throw e;
            }
        }
        throw new IOException("Could not reserve a unique download filename.");
    }

    static String safeName(String raw) {
        if (INVALID_NAME.matcher(raw).find()) throw new IllegalArgumentException("Invalid export filename.");
        String name = raw.trim().replaceAll("[<>:\"|?*]", "_");
        if (name.isEmpty() || name.equals(".") || name.equals("..")) {
            throw new IllegalArgumentException("Invalid export filename.");
        }
        int end = name.offsetByCodePoints(0, Math.min(100, name.codePointCount(0, name.length())));
        while (name.substring(0, end).getBytes(StandardCharsets.UTF_8).length > 240) {
            end = name.offsetByCodePoints(end, -1);
        }
        return name.substring(0, end);
    }

    private static final class Export {
        final String name;
        final long totalSize;
        final Uri uri;
        final File partial;
        final OutputStream output;
        long written;

        Export(String name, long totalSize, Uri uri, File partial, OutputStream output) {
            this.name = name;
            this.totalSize = totalSize;
            this.uri = uri;
            this.partial = partial;
            this.output = output;
        }
    }
}
