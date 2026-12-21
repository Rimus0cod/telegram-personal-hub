package ua.pp.telegramhub.gym;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.media.MediaRecorder;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(
    name = "NativeUtils",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
    }
)
public class NativeUtilsPlugin extends Plugin {
    private MediaRecorder audioRecorder = null;
    private File audioFile = null;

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

    @PluginMethod
    public void startAudioRecord(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "audioPermissionCallback");
            return;
        }
        beginRecording(call);
    }

    @PermissionCallback
    private void audioPermissionCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            beginRecording(call);
        } else {
            call.reject("Microphone permission denied", "PERMISSION_DENIED");
        }
    }

    @SuppressWarnings("deprecation")
    private synchronized void beginRecording(PluginCall call) {
        cleanupRecorder(true);
        try {
            File outFile = new File(
                getContext().getCacheDir(),
                "voice_" + System.currentTimeMillis() + ".m4a"
            );
            MediaRecorder recorder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                ? new MediaRecorder(getContext())
                : new MediaRecorder();
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            recorder.setAudioSamplingRate(16000);
            recorder.setAudioEncodingBitRate(64000);
            recorder.setAudioChannels(1);
            recorder.setOutputFile(outFile.getAbsolutePath());
            recorder.prepare();
            recorder.start();
            audioRecorder = recorder;
            audioFile = outFile;
            call.resolve();
        } catch (Exception e) {
            cleanupRecorder(true);
            call.reject("Failed to start audio recording: " + e.getMessage(), "RECORD_START_FAILED", e);
        }
    }

    @PluginMethod
    public synchronized void stopAudioRecord(PluginCall call) {
        MediaRecorder recorder = audioRecorder;
        File file = audioFile;
        audioRecorder = null;
        audioFile = null;
        if (recorder == null || file == null) {
            if (file != null) {
                file.delete();
            }
            call.reject("No active recording", "NO_RECORDING");
            return;
        }
        try {
            try {
                recorder.stop();
            } finally {
                recorder.reset();
                recorder.release();
            }
            if (!file.exists() || file.length() == 0L) {
                call.reject("Recording is empty", "EMPTY_RECORDING");
                return;
            }
            byte[] bytes = readAllBytes(file);
            String base64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
            JSObject result = new JSObject();
            result.put("base64", base64);
            result.put("mimeType", "audio/mp4");
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Failed to stop audio recording: " + e.getMessage(), "RECORD_STOP_FAILED", e);
        } finally {
            file.delete();
        }
    }

    @PluginMethod
    public synchronized void cancelAudioRecord(PluginCall call) {
        cleanupRecorder(true);
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        cleanupRecorder(true);
        super.handleOnDestroy();
    }

    private synchronized void cleanupRecorder(boolean deleteFile) {
        if (audioRecorder != null) {
            try {
                audioRecorder.stop();
            } catch (Exception ignored) {
                // Ignore stop failures during cleanup.
            }
            try {
                audioRecorder.reset();
                audioRecorder.release();
            } catch (Exception ignored) {
                // Ignore release failures during cleanup.
            }
            audioRecorder = null;
        }
        if (deleteFile && audioFile != null) {
            try {
                audioFile.delete();
            } catch (Exception ignored) {
                // Ignore delete failures during cleanup.
            }
            audioFile = null;
        }
    }

    private static byte[] readAllBytes(File file) throws Exception {
        try (FileInputStream fis = new FileInputStream(file);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = fis.read(buffer)) != -1) {
                bos.write(buffer, 0, read);
            }
            return bos.toByteArray();
        }
    }
}
