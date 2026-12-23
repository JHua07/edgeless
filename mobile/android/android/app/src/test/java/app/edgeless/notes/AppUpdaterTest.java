package app.edgeless.notes;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

public class AppUpdaterTest {
    @Rule public TemporaryFolder temp = new TemporaryFolder();

    @Test
    public void comparesSemanticVersionsAccurately() {
        assertTrue(AppUpdater.compareVersions("1.0.5", "1.0.4") > 0);
        assertTrue(AppUpdater.compareVersions("1.1.0", "1.0.9") > 0);
        assertTrue(AppUpdater.compareVersions("2.0.0", "1.9.9") > 0);
        assertEquals(0, AppUpdater.compareVersions("v1.0.5", "1.0.5"));
        assertTrue(AppUpdater.compareVersions("1.0.4", "1.0.5") < 0);
        assertTrue(AppUpdater.compareVersions("1.10", "1.9") > 0);
        assertEquals(0, AppUpdater.compareVersions("1.10.0", "1.10"));
        assertTrue(AppUpdater.isStableVersion("1.10.0"));
        assertFalse(AppUpdater.isStableVersion("1.10.0-rc.1"));
    }

    @Test(expected = IllegalArgumentException.class)
    public void rejectsUntrustedDownloadUrls() throws Exception {
        AppUpdater.downloadApk(temp.getRoot(), "https://unrelated.example.test/app.apk", "1.0.4", apk -> {}, null);
    }

    @Test
    public void rejectsEmptyTruncatedAndOversizeStreamsBeforeArchiveValidation() throws Exception {
        File dir = temp.newFolder();
        for (long declared : new long[]{0, 2, 4, 120L * 1024 * 1024 + 1}) {
            assertThrows(IOException.class, () -> AppUpdater.storeApk(dir,
                    new ByteArrayInputStream(new byte[]{1, 2, 3}), declared,
                    apk -> { throw new AssertionError("Invalid byte count was accepted"); }, null));
        }
        assertThrows(IOException.class, () -> AppUpdater.storeApk(dir,
                new ByteArrayInputStream(new byte[0]), -1, apk -> {}, null));
        assertEquals(0, dir.list().length);
    }

    @Test
    public void validatesArchiveBeforePublishingAndReportsUnknownLengthProgress() throws Exception {
        File dir = temp.newFolder();
        byte[] bytes = {1, 2, 3};
        File target = new File(dir, "edgeless-update.apk");
        List<Integer> progress = new ArrayList<>();
        File saved = AppUpdater.storeApk(dir, new ByteArrayInputStream(bytes), -1, apk -> {
            assertFalse(target.exists());
            assertArrayEquals(bytes, Files.readAllBytes(apk.toPath()));
        }, (percent, downloaded, total) -> {
            assertEquals(bytes.length, downloaded);
            progress.add(percent);
        });
        assertEquals(target, saved);
        assertEquals(List.of(-1, 100), progress);
        assertArrayEquals(bytes, Files.readAllBytes(target.toPath()));
        assertThrows(IOException.class, () -> AppUpdater.storeApk(dir,
                new ByteArrayInputStream(new byte[]{4}), 1,
                apk -> { throw new IOException("Archive rejected"); }, null));
        assertArrayEquals(bytes, Files.readAllBytes(target.toPath()));
        assertArrayEquals(new String[]{target.getName()}, dir.list());
    }
}
