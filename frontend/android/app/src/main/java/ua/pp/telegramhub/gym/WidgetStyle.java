package ua.pp.telegramhub.gym;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;

final class WidgetStyle {
    static final String[] NAMES={"Прозрачное стекло","Белое стекло","Классика","AMOLED","Минимализм"};
    static final int[] OPACITY={32,67,100,100,0};
    static final int[] ACCENTS={0,0xff90dbff,0xff58ecbd,0xffffbb72,0xffffa6ce,0xffb6a4ff};
    int style, opacity, accent, radius=26, scale=100, ink;
    boolean remaining=true, details=true, favorites, progress;

    void select(int i) {
        style=i;
        opacity=OPACITY[i];
        ink=0;
        accent=0;
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("widget_styles",Context.MODE_PRIVATE);
    }

    static WidgetStyle load(Context c,int id,boolean food) {
        WidgetStyle s=new WidgetStyle();
        s.select(food?1:0);
        try {
            JSONObject v=new JSONObject(prefs(c).getString("style"+id,"{}"));
            int i=v.optInt("style",s.style);
            if(i>=0 && i<NAMES.length)s.select(i);
            s.opacity=v.optInt("opacity",s.opacity);
            s.accent=v.optInt("accent");
            s.ink=v.optInt("ink");
            s.radius=v.optInt("radius",26);
            s.scale=v.optInt("scale",100);
            s.remaining=v.optBoolean("remaining",true);
            s.details=v.optBoolean("details",true);
            s.favorites=v.optBoolean("favorites");
            s.progress=v.optBoolean("progress");
        } catch(Exception ignored) { /* Keep usable defaults. */ }
        return s;
    }

    void save(Context c,int id) {
        prefs(c).edit().putString("style"+id,encode()).apply();
    }

    String encode() {
        try {
            JSONObject v=new JSONObject().put("style",style).put("opacity",opacity)
                .put("accent",accent).put("ink",ink).put("scale",scale).put("radius",radius)
                .put("favorites",favorites).put("progress",progress)
                .put("remaining",remaining).put("details",details);
            return v.toString();
        } catch(org.json.JSONException e) { throw new IllegalStateException(e); }
    }

    static void install(Context c,int id,String encoded) {
        prefs(c).edit().putString("style"+id,encoded).apply();
    }

    static void remove(Context c,int id) {
        prefs(c).edit().remove("style"+id).apply();
    }
}
