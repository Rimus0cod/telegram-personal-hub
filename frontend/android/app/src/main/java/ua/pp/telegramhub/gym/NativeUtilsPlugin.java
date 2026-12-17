package ua.pp.telegramhub.gym;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import androidx.core.content.FileProvider;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "NativeUtils")
public class NativeUtilsPlugin extends Plugin {

    @PluginMethod
    public void copyToClipboard(PluginCall call) {
        String text = call.getString("text");
        if (text == null) {
            call.reject("text is required");
            return;
        }
        ClipboardManager clipboard =
            (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        if (clipboard == null) {
            call.reject("Clipboard unavailable");
            return;
        }
        clipboard.setPrimaryClip(ClipData.newPlainText("Personal Hub", text));
        call.resolve();
    }

    @PluginMethod
    public void shareText(PluginCall call) {
        String text = call.getString("text");
        String title = call.getString("title", "Personal Hub");
        if (text == null) {
            call.reject("text is required");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_SEND);
        intent.setType("text/plain");
        intent.putExtra(Intent.EXTRA_SUBJECT, title);
        intent.putExtra(Intent.EXTRA_TEXT, text);
        Intent chooser = Intent.createChooser(intent, title);
        getActivity().runOnUiThread(() -> {
            getActivity().startActivity(chooser);
            call.resolve();
        });
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String filename = call.getString("filename", "export.csv");
        String mimeType = call.getString("mimeType", "text/csv");
        String content = call.getString("content");
        if (content == null) {
            call.reject("content is required");
            return;
        }
        try {
            String safeName = new File(filename).getName();
            if (safeName.isEmpty()) {
                safeName = "export.csv";
            }
            File exportsDir = new File(getContext().getCacheDir(), "exports");
            if (!exportsDir.exists()) {
                exportsDir.mkdirs();
            }
            File outFile = new File(exportsDir, safeName);
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                fos.write(content.getBytes(StandardCharsets.UTF_8));
            }
            Uri uri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                outFile
            );
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType(mimeType);
            intent.putExtra(Intent.EXTRA_STREAM, uri);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(intent, safeName);
            getActivity().runOnUiThread(() -> {
                getActivity().startActivity(chooser);
                call.resolve();
            });
        } catch (Exception e) {
            call.reject("Failed to share file", e);
        }
    }
}
