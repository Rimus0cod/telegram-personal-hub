package ua.pp.telegramhub.gym;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.health.connect.*;
import android.health.connect.datatypes.StepsRecord;
import android.os.Build;
import android.os.OutcomeReceiver;
import android.os.ext.SdkExtensions;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.time.ZonedDateTime;

@CapacitorPlugin(name="HealthSteps", permissions={
    @Permission(alias="steps", strings={"android.permission.health.READ_STEPS"})
})
public class HealthStepsPlugin extends Plugin {
    private static final String READ = "android.permission.health.READ_STEPS";

    static void clear(Context c) {
        c.getSharedPreferences("step_access", Context.MODE_PRIVATE).edit().remove("owner").apply();
    }

    private long owner(PluginCall call) {
        long id = call.getData().optLong("owner");
        return id > 0 && WidgetData.read(getContext()).optLong("owner")==id ? id : 0;
    }

    private boolean enabled(PluginCall call) {
        long id=owner(call);
        return id>0 && getContext().getSharedPreferences("step_access",Context.MODE_PRIVATE)
            .getLong("owner",0)==id && getContext().checkSelfPermission(READ)==PackageManager.PERMISSION_GRANTED;
    }

    private boolean available() {
        return Build.VERSION.SDK_INT>=34 && SdkExtensions.getExtensionVersion(34)>=7
            && Api34.available(getContext());
    }

    private static void result(PluginCall call,String state,Long count) {
        JSObject data=new JSObject();
        data.put("state",state);
        if(count!=null)data.put("count",count);
        call.resolve(data);
    }

    @PluginMethod public void today(PluginCall call) {
        if(!available()) { result(call,"unavailable",null); return; }
        if(!enabled(call)) { result(call,"off",null); return; }
        try { Api34.read(this,call); }
        catch (RuntimeException error) { result(call,"error",null); }
    }

    @PluginMethod public void connect(PluginCall call) {
        if(!available() || owner(call)==0) { result(call,"unavailable",null); return; }
        if(getContext().checkSelfPermission(READ)==PackageManager.PERMISSION_GRANTED) granted(call);
        else requestPermissionForAlias("steps",call,"granted");
    }

    @PermissionCallback private void granted(PluginCall call) {
        long id=owner(call);
        if(id==0 || getContext().checkSelfPermission(READ)!=PackageManager.PERMISSION_GRANTED) {
            result(call,"denied",null);
            return;
        }
        getContext().getSharedPreferences("step_access",Context.MODE_PRIVATE).edit().putLong("owner",id).apply();
        today(call);
    }

    @PluginMethod public void disconnect(PluginCall call) {
        if(owner(call)>0)clear(getContext());
        result(call,"off",null);
    }

    @PluginMethod public void settings(PluginCall call) {
        if(!available()) { call.reject("Unavailable"); return; }
        try {
            getActivity().startActivity(new Intent(HealthConnectManager.ACTION_MANAGE_HEALTH_PERMISSIONS)
                .putExtra(Intent.EXTRA_PACKAGE_NAME,getContext().getPackageName()));
            call.resolve();
        } catch(RuntimeException error) { call.reject("Unavailable"); }
    }

    @RequiresApi(34)
    private static final class Api34 {
        static boolean available(Context c) { return c.getSystemService(HealthConnectManager.class)!=null; }

        static void read(HealthStepsPlugin plugin,PluginCall call) {
            Context c=plugin.getContext();
            ZonedDateTime now=ZonedDateTime.now();
            TimeInstantRangeFilter filter=new TimeInstantRangeFilter.Builder()
                .setStartTime(now.toLocalDate().atStartOfDay(now.getZone()).toInstant())
                .setEndTime(now.toInstant()).build();
            AggregateRecordsRequest<Long> request=new AggregateRecordsRequest.Builder<Long>(filter)
                .addAggregationType(StepsRecord.STEPS_COUNT_TOTAL).build();
            c.getSystemService(HealthConnectManager.class).aggregate(request,c.getMainExecutor(),
                new OutcomeReceiver<AggregateRecordsResponse<Long>,HealthConnectException>(){
                    public void onResult(AggregateRecordsResponse<Long> response) {
                        if(!plugin.enabled(call)){result(call,"off",null);return;}
                        result(call,"on",response.get(StepsRecord.STEPS_COUNT_TOTAL));
                    }
                    public void onError(HealthConnectException error){result(call,"error",null);}
                });
        }
    }
}
