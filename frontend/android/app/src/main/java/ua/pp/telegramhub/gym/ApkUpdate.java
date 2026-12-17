package ua.pp.telegramhub.gym;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONException;
import org.json.JSONObject;

final class ApkUpdate {
    private static final String BASE = "https://telegram-hub.pp.ua/api/v1/android/apk/";
    private static final int LIMIT = 64 * 1024 * 1024;
    private final int code, size;
    private final String version, sha256;

    ApkUpdate(JSONObject data) throws JSONException {
        code = data.getInt("code");
        size = data.getInt("size");
        version = data.getString("version");
        sha256 = data.getString("sha256");
        if (code <= 0 || code > 2100000000 || size <= 0 || size > LIMIT ||
            !version.matches("[0-9]+\\.[0-9]+\\.[0-9]+") || !sha256.matches("[a-f0-9]{64}")) {
            throw new IllegalArgumentException("Invalid release");
        }
    }

    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private static Signature[] signers(PackageInfo info) {
        if (Build.VERSION.SDK_INT < 28) return info.signatures;
        return info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
    }

    boolean matches(PackageInfo installed, PackageInfo candidate) {
        if (candidate == null || !installed.packageName.equals(candidate.packageName)
            || versionCode(candidate) != code || versionCode(installed) >= code
            || !version.equals(candidate.versionName)) return false;
        Signature[] trusted = signers(installed);
        return trusted != null && trusted.length > 0 && Arrays.equals(trusted, signers(candidate));
    }

    boolean intact(File file) throws Exception {
        if (!file.isFile() || file.length() != size) return false;
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[32768];
            int count;
            while ((count = in.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        StringBuilder hex = new StringBuilder(64);
        for (byte b : digest.digest()) {
            hex.append(Character.forDigit((b & 255) >>> 4, 16));
            hex.append(Character.forDigit(b & 15, 16));
        }
        return sha256.contentEquals(hex);
    }

    private boolean verified(Context context, File apk) throws Exception {
        if (!intact(apk)) return false;
        PackageManager pm = context.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28
            ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        return matches(pm.getPackageInfo(context.getPackageName(), flags),
            pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags));
    }

    static File directory(Context context) {
        return new File(context.getCacheDir(), "app-updates");
    }

    File cached(Context context) throws Exception {
        File apk = new File(directory(context), sha256 + ".apk");
        return verified(context, apk) ? apk : null;
    }

    private Network wifi(Context context) {
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        Network active = manager.getActiveNetwork();
        NetworkCapabilities caps = manager.getNetworkCapabilities(active);
        return caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
            && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ? active : null;
    }

    boolean prepare(Context context, boolean automatic) throws Exception {
        if (cached(context) != null) return true;
        Network network = automatic ? wifi(context) : null;
        if (automatic && network == null) return false;
        String token = new JSONObject(SecureAuthStoragePlugin.readSession(context)).getString("accessToken");
        if (token.isEmpty()) throw new IOException();
        URL url = new URL(BASE + sha256);
        HttpsURLConnection connection = (HttpsURLConnection) (network == null
            ? url.openConnection() : network.openConnection(url));
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(10000);
        connection.setReadTimeout(20000);
        connection.setRequestProperty("Authorization", "Bearer " + token);
        File dir = directory(context);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
        File temp = File.createTempFile("incoming-", ".apk", dir);
        try {
            if (connection.getResponseCode() != 200) throw new IOException();
            try (InputStream in = connection.getInputStream(); FileOutputStream out = new FileOutputStream(temp)) {
                copy(in, out);
            }
            if (!verified(context, temp) || !temp.renameTo(new File(dir, sha256 + ".apk"))) {
                throw new IOException();
            }
            return true;
        } finally {
            connection.disconnect();
            temp.delete();
        }
    }

    void copy(InputStream in, FileOutputStream out) throws IOException {
        byte[] buffer = new byte[32768];
        int count, total = 0;
        while ((count = in.read(buffer)) != -1) {
            total += count;
            if (total > size || Thread.currentThread().isInterrupted()) throw new IOException();
            out.write(buffer, 0, count);
        }
        if (total != size) throw new IOException();
    }
}
