package ua.pp.telegramhub.gym;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name="HomeWidgets")
public class HomeWidgetsPlugin extends Plugin {
    static final String PREFIX = "ua.pp.telegramhub.gym.widget.";

    @PluginMethod public void configure(PluginCall call) {
        getActivity().startActivity(new Intent(getActivity(), WidgetSettings.class));
        call.resolve();
    }

    @Override protected void handleOnNewIntent(Intent intent) {
        String action = intent.getAction();
        if (action == null || !action.startsWith(PREFIX)
                || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        String target = action.substring(PREFIX.length());
        if (!target.matches("nutrition|add|workout|history|favorites|progress")) return;
        JSObject event = new JSObject();
        event.put("target", target);
        notifyListeners("open", event, true);
    }

    @PluginMethod public void update(PluginCall call) {
        try {
            WidgetData.update(getContext(), call.getData());
            call.resolve();
        } catch (Exception error) {
            call.reject("Widget update failed");
        }
    }
}
