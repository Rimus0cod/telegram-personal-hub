package ua.pp.telegramhub.gym;

import android.app.Activity;
import android.app.PendingIntent;
import android.os.Build;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.content.res.Configuration;
import android.content.res.ColorStateList;
import androidx.core.view.WindowCompat;
import android.widget.*;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import org.json.JSONObject;

public final class WidgetSettings extends Activity {
    private int id;
    private boolean food;
    private WidgetStyle style;
    private ImageView preview;
    private LinearLayout controls;
    private int ink,surface;
    private final int[][] papers={
        {0xff061a47,0xff327aad,0xff3f3479,0xff170e3c},
        {0xff401335,0xffc45f59,0xff942953,0xff3f1543},
        {0xff8eafe5,0xffd1ecfa,0xffb3b7f2,0xffdecffa}
    };
    private int paper;
    private int dp(int value){return Math.round(value*getResources().getDisplayMetrics().density);}

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setResult(RESULT_CANCELED);
        id=getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID,AppWidgetManager.INVALID_APPWIDGET_ID);
        boolean adding=id==AppWidgetManager.INVALID_APPWIDGET_ID;
        if(adding)food=true;
        else {
            AppWidgetProviderInfo info=AppWidgetManager.getInstance(this).getAppWidgetInfo(id);
            if(info==null){finish();return;}
            food=new ComponentName(this,NutritionWidget.class).equals(info.provider);
            if(!food && !new ComponentName(this,WorkoutWidget.class).equals(info.provider)){finish();return;}
        }
        style=WidgetStyle.load(this,id,food);
        LinearLayout root=new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        boolean night=(getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)==Configuration.UI_MODE_NIGHT_YES;
        ink=night?0xfff1f2f5:0xff162340;
        surface=night?0xff252831:Color.WHITE;
        root.setBackgroundColor(night?0xff15171c:0xfff2f5fb);
        WindowCompat.setDecorFitsSystemWindows(getWindow(),false);
        WindowCompat.getInsetsController(getWindow(),getWindow().getDecorView()).setAppearanceLightStatusBars(!night);
        WindowCompat.getInsetsController(getWindow(),getWindow().getDecorView()).setAppearanceLightNavigationBars(!night);
        ViewCompat.setOnApplyWindowInsetsListener(root,(v,insets)->{
            androidx.core.graphics.Insets b=insets.getInsets(WindowInsetsCompat.Type.systemBars()|WindowInsetsCompat.Type.displayCutout());
            v.setPadding(dp(16)+b.left,b.top+dp(8),dp(16)+b.right,b.bottom+dp(10));
            return insets;
        });
        root.addView(label(adding?"Виджеты":food?"Питание":"Тренировка",24));
        preview=new ImageView(this);
        preview.setPadding(dp(15),dp(12),dp(15),dp(12));
        preview.setBackground(round(papers[0],28));
        preview.setContentDescription("Сменить фон примера");
        preview.setOnClickListener(v->{
            paper=(paper+1)%papers.length;
            preview.setBackground(round(papers[paper],28));
        });
        root.addView(preview,-1,dp(Math.min(204,getResources().getConfiguration().screenHeightDp/4)));
        preview.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob)->redraw());
        ScrollView scroll=new ScrollView(this);
        scroll.setPadding(0,0,0,dp(8));
        controls=new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(controls);
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        Button save=button(adding?"Добавить на рабочий стол":"Сохранить",true);
        save.setOnClickListener(v->{
            if(adding){pin();return;}
            style.save(this,id);
            HubWidget.render(this,id,food);
            setResult(RESULT_OK,new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID,id));
            finish();
        });
        root.addView(save,-1,dp(50));
        populate();
        setContentView(root);
    }

    private void pin() {
        AppWidgetManager manager=AppWidgetManager.getInstance(this);
        if(Build.VERSION.SDK_INT>=26 && manager.isRequestPinAppWidgetSupported()){
            Class<?> type=food?NutritionWidget.class:WorkoutWidget.class;
            Intent result=new Intent(this,type).setAction("ua.pp.telegramhub.gym.PINNED")
                .putExtra("style",style.encode());
            int flags=PendingIntent.FLAG_ONE_SHOT;
            if(Build.VERSION.SDK_INT>=31)flags|=PendingIntent.FLAG_MUTABLE;
            PendingIntent callback=PendingIntent.getBroadcast(this,(int)System.nanoTime(),result,flags);
            if(manager.requestPinAppWidget(new ComponentName(this,type),null,callback))return;
            callback.cancel();
        }
        Toast.makeText(this,"Удерживайте рабочий стол → Виджеты → Personal Hub",Toast.LENGTH_LONG).show();
    }

    private GradientDrawable round(int[] colors,int radius){
        GradientDrawable d=new GradientDrawable(GradientDrawable.Orientation.TL_BR,colors);
        d.setCornerRadius(dp(radius));
        return d;
    }

    private TextView label(String text,int size){
        TextView label=new TextView(this);
        label.setText(text);label.setTextColor(ink);label.setTextSize(size);
        label.setPadding(dp(4),dp(9),0,dp(8));
        return label;
    }

    private Button button(String text,boolean selected){
        Button b=new Button(this);
        b.setAllCaps(false);b.setText(text);b.setTextSize(14);
        b.setTextColor(selected?Color.WHITE:ink);
        int color=selected?0xff4162b7:surface;
        b.setStateListAnimator(null);
        b.setElevation(0);
        b.setBackground(round(new int[]{color,color},16));
        b.setSelected(selected);
        b.setPadding(dp(11),0,dp(11),0);
        return b;
    }

    private interface Choice { void choose(int value); }
    private void choices(String name,String[] labels,int selected,Choice action){
        controls.addView(label(name,16));
        GridLayout grid=new GridLayout(this);
        int columns=labels.length==3?3:2;
        grid.setColumnCount(columns);
        for(int i=0;i<labels.length;i++){
            int n=i;
            Button b=button(labels[i],i==selected);
            b.setOnClickListener(v->{action.choose(n);populate();});
            GridLayout.LayoutParams lp=new GridLayout.LayoutParams(GridLayout.spec(GridLayout.UNDEFINED),GridLayout.spec(GridLayout.UNDEFINED,1f));
            lp.width=0;lp.height=dp(53);lp.setMargins(dp(3),dp(3),dp(3),dp(3));
            grid.addView(b,lp);
        }
        controls.addView(grid);
    }

    private void slider(String name,int min,int max,int value,String unit,Choice action) {
        TextView title=label(name+"   "+value+unit,15);
        controls.addView(title);
        SeekBar bar=new SeekBar(this);
        ColorStateList tint=ColorStateList.valueOf(surface==Color.WHITE?0xff3658ab:0xff9cb9ff);
        bar.setProgressTintList(tint);
        bar.setThumbTintList(tint);
        bar.setMax(max-min);bar.setProgress(value-min);
        bar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){
            public void onStartTrackingTouch(SeekBar v){}
            public void onStopTrackingTouch(SeekBar v){}
            public void onProgressChanged(SeekBar v,int n,boolean user){
                if(!user)return;
                title.setText(name+"   "+(min+n)+unit);
                action.choose(min+n);redraw();
            }
        });
        bar.setContentDescription(name);
        controls.addView(bar,-1,dp(44));
    }

    private void populate(){
        controls.removeAllViews();
        controls.addView(label("Данные для примера · нажми на виджет для смены фона",12));
        if(id==AppWidgetManager.INVALID_APPWIDGET_ID){
            choices("Виджет",new String[]{"Питание","Тренировка"},food?0:1,n->{food=n==0;});
        }
        if(food)choices("По кнопке +",new String[]{"Каталог","Избранное"},style.favorites?1:0,n->style.favorites=n==1);
        else choices("После тренировки",new String[]{"История","Прогресс"},style.progress?1:0,n->style.progress=n==1);
        choices("Стиль",WidgetStyle.NAMES,style.style,style::select);
        slider("Прозрачность",0,100,100-style.opacity,"%",n->style.opacity=100-n);
        choices("Текст",new String[]{"Авто","Белый","Тёмный"},style.ink,n->style.ink=n);
        int chosen=0;
        for(int i=0;i<WidgetStyle.ACCENTS.length;i++)if(style.accent==WidgetStyle.ACCENTS[i])chosen=i;
        choices("Индикаторы",new String[]{"Авто","Голубой","Мята","Персик","Розовый","Сирень"},chosen,n->style.accent=WidgetStyle.ACCENTS[n]);
        slider("Скругление",0,36,style.radius,"",n->style.radius=n);
        slider("Размер текста",85,115,style.scale,"%",n->style.scale=n);
        if(food)choices("Калории",new String[]{"Осталось","Съедено"},style.remaining?0:1,n->style.remaining=n==0);
        choices(food?"Белки, жиры и углеводы":"Подробности",new String[]{"Показать","Скрыть"},style.details?0:1,n->style.details=n==0);
        redraw();
    }

    static JSONObject example(boolean food) {
        try {
            return new JSONObject(food?
                "{calories:1640,goal:2400,protein:{value:112,goal:150},fat:{value:48,goal:80},carbs:{value:190,goal:270}}":
                "{state:'active',title:'Жим лёжа',done:8,total:20}");
        } catch(Exception e){throw new IllegalStateException(e);}
    }

    private void redraw(){
        if(preview.getWidth()<=0)return;
        float scale=getResources().getDisplayMetrics().density;
        WidgetArt art=new WidgetArt(this,Math.round((preview.getWidth()-dp(30))/scale),
            Math.round((preview.getHeight()-dp(24))/scale),style);
        preview.setImageBitmap(art.draw(food,example(food),true));
    }
}
