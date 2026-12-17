package ua.pp.telegramhub.gym;

import static org.junit.Assert.*;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import java.io.File;
import java.io.FileOutputStream;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=34,qualifiers="xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class WidgetTest {
    private final Context c=RuntimeEnvironment.getApplication();

    @Test public void launchThemeDoesNotAssignSplashToEveryView() {
        android.content.res.Resources.Theme theme=c.getResources().newTheme();
        theme.applyStyle(R.style.AppTheme_NoActionBarLaunch,true);
        android.util.TypedValue attr=new android.util.TypedValue();
        assertTrue(theme.resolveAttribute(androidx.core.splashscreen.R.attr.postSplashScreenTheme,attr,true));
        assertEquals(R.style.AppTheme_NoActionBar,attr.resourceId);
        theme.applyStyle(R.style.AppTheme_NoActionBar,true);
        assertFalse(theme.resolveAttribute(android.R.attr.background,attr,true)
            && attr.resourceId==R.drawable.splash);
    }

    @Test public void workoutPercentageIsVisuallyCenteredInsideRing() throws Exception {
        int width=320;
        for(int height:new int[]{108,156,190})for(int scale:new int[]{85,100,115})
            for(int percent:new int[]{0,5,40,99,100}){
                WidgetStyle style=new WidgetStyle();
                style.select(3);
                style.scale=scale;
                WidgetArt art=new WidgetArt(c,width,height,style);
                Bitmap image=art.draw(false,WidgetSettings.example(false).put("done",percent).put("total",100),true);
                float density=(float)image.getWidth()/width;
                float r=Math.min(23,height*.14f);
                float cx=(width-width*.056f-r-2)*density, cy=height*.45f*density;
                android.graphics.Rect pixels=new android.graphics.Rect();
                for(int y=(int)(cy-r*density);y<=cy+r*density;y++){
                    for(int x=(int)(cx-r*density);x<=cx+r*density;x++){
                        if(Math.hypot(x+.5-cx,y+.5-cy)<r*density*.89 && Color.red(image.getPixel(x,y))>150)
                            pixels.union(x,y,x+1,y+1);
                    }
                }
                String tag=height+"dp, "+scale+"%, value "+percent;
                assertFalse(tag,pixels.isEmpty());
                assertEquals(tag,cx,pixels.exactCenterX(),density);
                assertEquals(tag,cy,pixels.exactCenterY(),density);
                assertTrue(tag,art.description().contains(percent+"%"));
            }
    }

    @Test public void editorRendersBothTypesAndSwitchesStyles() {
        try (org.robolectric.android.controller.ActivityController<WidgetSettings> controller =
             org.robolectric.Robolectric.buildActivity(WidgetSettings.class).setup()) {
            WidgetSettings activity=controller.get();
            android.view.View root=activity.getWindow().getDecorView();
            for(String option:new String[]{"Тренировка","Прозрачное стекло","AMOLED","Питание","Белое стекло"}){
                java.util.ArrayList<android.view.View> matches=new java.util.ArrayList<>();
                root.findViewsWithText(matches,option,android.view.View.FIND_VIEWS_WITH_TEXT);
                assertFalse(option,matches.isEmpty());
                assertTrue(matches.get(0).performClick());
            }
            assertFalse(activity.isFinishing());
        }
    }

    @Test public void workoutTargetChangesAfterCompletion() throws Exception {
        android.appwidget.AppWidgetManager manager=android.appwidget.AppWidgetManager.getInstance(c);
        org.robolectric.shadows.ShadowAppWidgetManager host=org.robolectric.Shadows.shadowOf(manager);
        int id=host.createWidget(WorkoutWidget.class,R.layout.hub_widget);
        WidgetData.bind(c,"{user:{id:9}}");
        for(String state:new String[]{"active","done"}){
            WidgetData.update(c,new JSONObject().put("owner",9).put("day",WidgetData.today())
                .put("gym",WidgetSettings.example(false).put("state",state)));
            HubWidget.render(c,id,false);
            assertTrue(host.getViewFor(id).findViewById(R.id.widget_content).performClick());
            assertEquals(HomeWidgetsPlugin.PREFIX+(state.equals("done")?"history":"workout"),
                org.robolectric.Shadows.shadowOf(RuntimeEnvironment.getApplication()).getNextStartedActivity().getAction());
        }
    }

    @Test public void customShortcutsAreScopedToEachWidget() throws Exception {
        android.appwidget.AppWidgetManager manager=android.appwidget.AppWidgetManager.getInstance(c);
        org.robolectric.shadows.ShadowAppWidgetManager host=org.robolectric.Shadows.shadowOf(manager);
        WidgetData.bind(c,"{user:{id:9}}");
        WidgetData.update(c,new JSONObject().put("owner",9).put("day",WidgetData.today())
            .put("food",WidgetSettings.example(true)).put("gym",WidgetSettings.example(false).put("state","done")));
        for(boolean food:new boolean[]{true,false}){
            int id=food?host.createWidget(NutritionWidget.class,R.layout.hub_widget)
                       :host.createWidget(WorkoutWidget.class,R.layout.hub_widget);
            WidgetStyle style=WidgetStyle.load(c,id,food);
            style.favorites=true;style.progress=true;
            style.save(c,id);
            HubWidget.render(c,id,food);
            assertTrue(host.getViewFor(id).findViewById(food?R.id.widget_add:R.id.widget_content).performClick());
            assertEquals(HomeWidgetsPlugin.PREFIX+(food?"favorites":"progress"),
                org.robolectric.Shadows.shadowOf(RuntimeEnvironment.getApplication()).getNextStartedActivity().getAction());
        }
    }

    @Test public void accountSwitchClearsStepAccess() {
        WidgetData.bind(c,"{user:{id:9}}");
        android.content.SharedPreferences prefs=c.getSharedPreferences("step_access",Context.MODE_PRIVATE);
        prefs.edit().putLong("owner",9).apply();
        WidgetData.bind(c,"{user:{id:9}}");
        assertEquals(9,prefs.getLong("owner",0));
        WidgetData.bind(c,"{user:{id:10}}");
        assertFalse(prefs.contains("owner"));
    }

    @Test public void launcherClicksAndLogout() throws Exception {
        android.appwidget.AppWidgetManager manager=android.appwidget.AppWidgetManager.getInstance(c);
        org.robolectric.shadows.ShadowAppWidgetManager host=org.robolectric.Shadows.shadowOf(manager);
        int id=host.createWidget(NutritionWidget.class,R.layout.hub_widget);
        WidgetData.bind(c,"{user:{id:7}}");
        WidgetData.update(c,new JSONObject().put("owner",7).put("day",WidgetData.today())
            .put("food",WidgetSettings.example(true)));
        HubWidget.render(c,id,true);
        android.view.View views=host.getViewFor(id);
        assertTrue(views.findViewById(R.id.widget_content).getContentDescription().toString().contains("760"));
        assertTrue(views.findViewById(R.id.widget_add).performClick());
        assertEquals(HomeWidgetsPlugin.PREFIX+"add",org.robolectric.Shadows.shadowOf(
            RuntimeEnvironment.getApplication()).getNextStartedActivity().getAction());
        WidgetData.bind(c,null);
        HubWidget.render(c,id,true);
        assertEquals(android.view.View.GONE,host.getViewFor(id).findViewById(R.id.widget_add).getVisibility());
        assertTrue(host.getViewFor(id).findViewById(R.id.widget_content).getContentDescription().toString().contains("Войти"));
    }

    @Test public void logoutAndAccountSwitchDiscardTotals() throws Exception {
        WidgetData.bind(c,"{user:{id:5}}");
        assertEquals(5,WidgetData.read(c).optLong("owner"));
        JSONObject update=new JSONObject().put("owner",5).put("day",WidgetData.today()).put("food",WidgetSettings.example(true));
        WidgetData.update(c,update);
        assertEquals(1640,WidgetData.read(c).getJSONObject("food").getInt("calories"));
        WidgetData.bind(c,"{user:{id:5}}");
        assertTrue(WidgetData.read(c).has("food"));
        WidgetData.bind(c,"{user:{id:7}}");
        WidgetData.update(c,update);
        assertFalse(WidgetData.read(c).has("food"));
        WidgetData.update(c,update.put("owner",7).put("day","2000-01-01"));
        assertFalse(WidgetData.read(c).has("food"));
        WidgetData.bind(c,null);
        assertEquals(0,WidgetData.read(c).length());
    }

    @Test public void settingsBelongToOneWidget() {
        WidgetStyle style=new WidgetStyle();
        style.select(3);style.opacity=55;style.details=false;
        style.save(c,10);
        assertEquals(55,WidgetStyle.load(c,10,true).opacity);
        assertFalse(WidgetStyle.load(c,10,true).details);
        assertEquals(1,WidgetStyle.load(c,11,true).style);
        WidgetStyle.remove(c,10);
        assertEquals(1,WidgetStyle.load(c,10,true).style);
    }

    @Test public void renderPreviewsAndSmallSizes() throws Exception {
        File dir=new File("build/widget-previews");
        dir.mkdirs();
        for(boolean food:new boolean[]{true,false})for(int i=0;i<5;i++)for(int width:new int[]{320,152,110}){
            WidgetStyle style=new WidgetStyle();
            style.select(i);
            int h=width==110?100:156;
            WidgetArt art=new WidgetArt(c,width,h,style);
            Bitmap image=art.draw(food,WidgetSettings.example(food),true);
            assertTrue(art.description().contains(food?"760":"Жим лёжа"));
            assertEquals(0,Color.alpha(image.getPixel(0,0)));
            Bitmap preview=Bitmap.createBitmap(image.getWidth(),image.getHeight(),Bitmap.Config.ARGB_8888);
            Canvas canvas=new Canvas(preview);
            canvas.drawColor(0xff385577);
            canvas.drawBitmap(image,0,0,null);
            try(FileOutputStream out=new FileOutputStream(new File(dir,(food?"nutrition":"workout")+i+"-"+width+".png"))){
                preview.compress(Bitmap.CompressFormat.PNG,100,out);
            }
            if(width==320 && i==1)try(FileOutputStream out=new FileOutputStream(new File(dir,(food?"nutrition":"workout")+"_preview.png"))){
                image.compress(Bitmap.CompressFormat.PNG,100,out);
            }
        }
    }
}
