package ua.pp.telegramhub.gym;

import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "TimerDiagnostics")
public class TimerDiagnosticsPlugin extends Plugin {

    @PluginMethod
    public void getDeliveredNotificationPostTime(PluginCall call) {
        int targetId = call.getInt("id", 42001);
        JSObject result = new JSObject();
        result.put("found", false);
        result.put("postTimeMs", JSObject.NULL);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            NotificationManager manager = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                StatusBarNotification[] active = manager.getActiveNotifications();
                if (active != null) {
                    for (StatusBarNotification sbn : active) {
                        if (sbn.getId() == targetId) {
                            result.put("found", true);
                            result.put("postTimeMs", sbn.getPostTime());
                            break;
                        }
                    }
                }
            }
        }

        call.resolve(result);
    }
}
