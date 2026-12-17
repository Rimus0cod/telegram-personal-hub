package ua.pp.telegramhub.gym;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "AppUpdates")
public class AppUpdatesPlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnDestroy() {
        worker.shutdownNow();
    }

    private void clean(String keep) {
        File[] files = ApkUpdate.directory(getContext()).listFiles();
        if (files == null) return;
        for (File file : files) {
            if (file.getName().endsWith(".apk") && !file.getName().equals(keep)) file.delete();
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        worker.execute(() -> {
            clean(null);
            call.resolve();
        });
    }

    @PluginMethod
    public void prepare(PluginCall call) {
        worker.execute(() -> {
            try {
                ApkUpdate release = new ApkUpdate(call.getData());
                clean(call.getString("sha256") + ".apk");
                boolean ready = release.prepare(getContext(), call.getBoolean("automatic", true));
                JSObject result = new JSObject();
                result.put("ready", ready);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Download or verification failed");
            }
        });
    }

    @PluginMethod
    public void install(PluginCall call) {
        worker.execute(() -> {
            try {
                File apk = new ApkUpdate(call.getData()).cached(getContext());
                if (apk == null) throw new IllegalStateException();
                getActivity().runOnUiThread(() -> launchInstaller(call, apk));
            } catch (Exception e) {
                call.reject("Invalid update");
            }
        });
    }

    static Intent installer(Uri uri) {
        return new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    private void launchInstaller(PluginCall call, File apk) {
        try {
            if (!getActivity().hasWindowFocus()) throw new IllegalStateException();
            boolean settings = Build.VERSION.SDK_INT >= 26 &&
                !getContext().getPackageManager().canRequestPackageInstalls();
            Intent intent = settings
                ? new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName()))
                : installer(FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk));
            getActivity().startActivity(intent);
            JSObject result = new JSObject();
            result.put("settings", settings);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Cannot open installer");
        }
    }
}
