package ua.pp.telegramhub.gym;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;
import org.json.JSONObject;

public abstract class HubWidget extends AppWidgetProvider {
    private static final int FLAGS = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;

    @Override public void onReceive(Context c, Intent intent) {
        String action = intent.getAction();
        if ("ua.pp.telegramhub.gym.PINNED".equals(action)) {
            int id=intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID,0);
            android.appwidget.AppWidgetProviderInfo info=AppWidgetManager.getInstance(c).getAppWidgetInfo(id);
            if(info!=null && new ComponentName(c,getClass()).equals(info.provider)){
                WidgetStyle.install(c,id,intent.getStringExtra("style"));
                render(c,id,this instanceof NutritionWidget);
            }
            return;
        }
        if (Intent.ACTION_DATE_CHANGED.equals(action) || Intent.ACTION_TIME_CHANGED.equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            AppWidgetManager manager = AppWidgetManager.getInstance(c);
            onUpdate(c, manager, manager.getAppWidgetIds(new ComponentName(c,getClass())));
        } else super.onReceive(c,intent);
    }

    @Override public void onUpdate(Context c, AppWidgetManager manager, int[] ids) {
        for (int id : ids) render(c,id,this instanceof NutritionWidget);
    }

    @Override public void onAppWidgetOptionsChanged(Context c, AppWidgetManager manager, int id, Bundle options) {
        render(c,id,this instanceof NutritionWidget);
    }

    @Override public void onDeleted(Context c, int[] ids) {
        for (int id: ids) WidgetStyle.remove(c,id);
    }

    static void refresh(Context c) {
        try {
            AppWidgetManager manager = AppWidgetManager.getInstance(c);
            for (Class<?> type : new Class<?>[]{NutritionWidget.class,WorkoutWidget.class}) {
                for (int id:manager.getAppWidgetIds(new ComponentName(c,type))) render(c,id,type==NutritionWidget.class);
            }
        } catch (RuntimeException ignored) { /* Launcher unavailable. Never interrupt authentication. */ }
    }

    private static PendingIntent open(Context c,String target) {
        Intent i = new Intent(c,MainActivity.class).setAction(HomeWidgetsPlugin.PREFIX + target)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c,0,i,FLAGS);
    }

    static void render(Context c,int id,boolean food) {
        AppWidgetManager manager=AppWidgetManager.getInstance(c);
        Bundle opts=manager.getAppWidgetOptions(id);
        boolean landscape=c.getResources().getConfiguration().orientation==Configuration.ORIENTATION_LANDSCAPE;
        int width=opts.getInt(landscape?AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH:AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH,310);
        int height=opts.getInt(landscape?AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT:AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT,150);
        JSONObject data=WidgetData.read(c);
        JSONObject item=WidgetData.today().equals(data.optString("day"))?data.optJSONObject(food?"food":"gym"):null;
        WidgetStyle style=WidgetStyle.load(c,id,food);
        WidgetArt art=new WidgetArt(c,width,height,style);
        RemoteViews views=new RemoteViews(c.getPackageName(),R.layout.hub_widget);
        views.setImageViewBitmap(R.id.widget_content,art.draw(food,item,data.optLong("owner")>0));
        views.setContentDescription(R.id.widget_content,art.description());
        views.setOnClickPendingIntent(R.id.widget_content,open(c,food?"nutrition":
            item!=null && "done".equals(item.optString("state"))?(style.progress?"progress":"history"):"workout"));
        if (food && item!=null) {
            views.setViewVisibility(R.id.widget_add,View.VISIBLE);
            views.setContentDescription(R.id.widget_add,style.favorites?"Избранное":"Добавить еду");
            views.setOnClickPendingIntent(R.id.widget_add,open(c,style.favorites?"favorites":"add"));
        } else views.setViewVisibility(R.id.widget_add,View.GONE);
        Intent settings=new Intent(c,WidgetSettings.class).setAction(AppWidgetManager.ACTION_APPWIDGET_CONFIGURE)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID,id);
        views.setOnClickPendingIntent(R.id.widget_settings,PendingIntent.getActivity(c,id,settings,FLAGS));
        manager.updateAppWidget(id,views);
    }
}
