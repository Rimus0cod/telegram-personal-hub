package ua.pp.telegramhub.gym;

import static org.junit.Assert.*;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=34)
public class ApkUpdateTest {
    private final Context context = RuntimeEnvironment.getApplication();

    private JSONObject manifest() throws Exception {
        return new JSONObject().put("code", 8).put("version", "1.3.2").put("size", 3)
            .put("sha256","ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    private PackageInfo info(int code, String signature) {
        PackageInfo p = new PackageInfo();
        p.packageName = context.getPackageName();
        p.setLongVersionCode(code);
        p.versionName = "1.3.2";
        p.signingInfo = new SigningInfo();
        Shadows.shadowOf(p.signingInfo).setSignatures(new Signature[]{new Signature(signature)});
        return p;
    }

    @Test public void verifiesIdentitySignerAndStrictUpgrade() throws Exception {
        ApkUpdate update = new ApkUpdate(manifest());
        PackageInfo trusted = info(7, "1234");
        assertTrue(update.matches(trusted, info(8, "1234")));
        assertFalse(update.matches(trusted, info(8, "4321")));
        assertFalse(update.matches(info(9, "1234"), info(8, "1234")));
        assertFalse(update.matches(info(8, "1234"), info(8, "1234")));
        assertFalse(update.matches(trusted, info(9, "1234")));
        assertFalse(update.matches(trusted, null));
        PackageInfo other = info(8, "1234");
        other.packageName = "other";
        assertFalse(update.matches(trusted, other));
    }

    @Test public void rejectsUntrustedPathAndExcessiveSize() {
        assertThrows(IllegalArgumentException.class, () -> new ApkUpdate(manifest().put("sha256", "../file")));
        assertThrows(IllegalArgumentException.class, () -> new ApkUpdate(manifest().put("size", 67108865)));
    }

    @Test public void checksDigestAndBoundsBeforeOpeningAnApk() throws Exception {
        ApkUpdate update = new ApkUpdate(manifest());
        File file = new File(context.getCacheDir(), "test.apk");
        for (String data : new String[]{"abc", "xyz", "ab", "abcd"}) {
            try (FileOutputStream out = new FileOutputStream(file)) {
                ByteArrayInputStream in = new ByteArrayInputStream(data.getBytes("UTF-8"));
                if (data.length() == 3) update.copy(in, out);
                else assertThrows(IOException.class, () -> update.copy(in, out));
            }
            assertEquals(data.equals("abc"), update.intact(file));
        }
    }

    @Test public void installerGetsOnlyReadAccessToContentUri() {
        // AndroidX FileProvider compares '/' paths, while the Robolectric host may use Windows paths.
        String authority = context.getPackageName() + ".fileprovider";
        android.content.pm.ProviderInfo provider = context.getPackageManager().resolveContentProvider(
            authority, android.content.pm.PackageManager.GET_META_DATA);
        assertNotNull(provider);
        assertFalse(provider.exported);
        assertTrue(provider.grantUriPermissions);
        assertEquals(R.xml.file_paths, provider.metaData.getInt("android.support.FILE_PROVIDER_PATHS"));
        Intent intent = AppUpdatesPlugin.installer(android.net.Uri.parse(
            "content://" + authority + "/my_cache_images/app-updates/test.apk"));
        assertEquals("content", intent.getData().getScheme());
        assertEquals(context.getPackageName() + ".fileprovider", intent.getData().getAuthority());
        assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, intent.getFlags());
        assertEquals("application/vnd.android.package-archive", intent.getType());
    }
}
