package ua.pp.telegramhub.gym;

import android.content.Context;
import java.io.BufferedReader;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import org.json.JSONObject;

/** Only totals and the current workout label, outside Android backups. No tokens. */
final class WidgetData {
    private static File file(Context c) {
        return new File(c.getNoBackupFilesDir(), "hub-widgets.json");
    }

    static String today() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    static synchronized JSONObject read(Context c) {
        try (BufferedReader in = new BufferedReader(new InputStreamReader(
                new FileInputStream(file(c)),StandardCharsets.UTF_8))) {
            return new JSONObject(in.readLine());
        } catch (Exception ignored) { return new JSONObject(); }
    }

    private static void write(Context c, JSONObject data) throws Exception {
        // Disposable snapshot, serialized with read/bind in this process. Incomplete writes
        // fail closed and are rebuilt from the authenticated session at next app launch.
        try (FileOutputStream out = new FileOutputStream(file(c))) {
            out.write(data.toString().getBytes(StandardCharsets.UTF_8));
        }
    }

    static synchronized void bind(Context c, String payload) {
        long owner = 0;
        try { owner = new JSONObject(payload).getJSONObject("user").getLong("id"); }
        catch (Exception ignored) { /* signed out */ }
        if (owner > 0 && read(c).optLong("owner") == owner) return;
        HealthStepsPlugin.clear(c);
        file(c).delete();
        if (owner > 0) {
            try { write(c, new JSONObject().put("owner", owner)); }
            catch (Exception ignored) { /* remain blank */ }
        }
        HubWidget.refresh(c);
    }

    static synchronized void update(Context c, JSONObject patch) throws Exception {
        JSONObject data = read(c);
        String day = today();
        long owner = data.optLong("owner");
        if (owner <= 0 || owner != patch.optLong("owner") || !day.equals(patch.optString("day"))) return;
        if (!day.equals(data.optString("day"))) data = new JSONObject().put("owner",owner).put("day",day);
        for (String key : new String[]{"food","gym"}) {
            JSONObject value = patch.optJSONObject(key);
            if (value != null && "refresh".equals(value.optString("state"))) data.remove(key);
            else if (value != null) data.put(key,value);
        }
        write(c, data);
        HubWidget.refresh(c);
    }
}
