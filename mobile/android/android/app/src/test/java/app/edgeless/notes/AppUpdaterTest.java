package app.edgeless.notes;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

public class AppUpdaterTest {
    @Test
    public void comparesSemanticVersionsAccurately() {
        assertTrue(AppUpdater.compareVersions("1.0.5", "1.0.4") > 0);
        assertTrue(AppUpdater.compareVersions("1.1.0", "1.0.9") > 0);
        assertTrue(AppUpdater.compareVersions("2.0.0", "1.9.9") > 0);
        assertEquals(0, AppUpdater.compareVersions("v1.0.5", "1.0.5"));
        assertTrue(AppUpdater.compareVersions("1.0.4", "1.0.5") < 0);
    }

    @Test(expected = IllegalArgumentException.class)
    public void rejectsUntrustedDownloadUrls() throws Exception {
        AppUpdater.downloadApk(new java.io.File("."), "https://evil.example.com/app.apk", "1.0.4", null);
    }
}
