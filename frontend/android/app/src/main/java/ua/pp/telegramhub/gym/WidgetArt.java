package ua.pp.telegramhub.gym;

import android.content.Context;
import android.content.res.Configuration;
import android.graphics.*;
import android.text.TextPaint;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import org.json.JSONObject;

/** Shared rendering for RemoteViews, the live editor and the launcher previews.
 * Coordinates are dp. A bounded bitmap keeps RemoteViews below launcher's bitmap budget. */
final class WidgetArt {
    private final WidgetStyle s;
    private final int w,h,ink,accent,muted,track;
    private final boolean light,compact;
    private final float pad;
    private final Bitmap bitmap;
    private final Canvas canvas;
    private final TextPaint paint=new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final StringBuilder spoken=new StringBuilder();
    private static final int WHITE=Color.WHITE, NAVY=0xff10223e;
    private static final String[] MACROS={"protein","fat","carbs"};
    private static final String[] LABELS={"Белки","Жиры","Углеводы"};

    WidgetArt(Context c,int width,int height,WidgetStyle style) {
        s=style;
        w=Math.max(108, width);
        h=Math.max(100, height);
        compact=w<238;
        pad=Math.min(19,Math.max(10,w*.056f));
        DisplayMetrics dm=c.getResources().getDisplayMetrics();
        float density=Math.min(dm.density,Math.min(1000f/w,640f/h));
        bitmap=Bitmap.createBitmap(Math.max(1,Math.round(w*density)),Math.max(1,Math.round(h*density)),Bitmap.Config.ARGB_8888);
        canvas=new Canvas(bitmap);
        canvas.scale(density,density);
        boolean night=(c.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)==Configuration.UI_MODE_NIGHT_YES;
        light=s.ink==2 || (s.ink==0 && (s.style==1 || (s.style==2 && !night)));
        ink=light?NAVY:WHITE;
        muted=alpha(ink,.86f);
        track=alpha(ink,light?.15f:.21f);
        accent=s.accent!=0?s.accent:s.style==3?0xff74ffc4:s.style==0||s.style==4?ink:light?0xff315cb4:0xffa2c2ff;
    }

    private static int alpha(int color,float opacity) {
        return (color & 0xffffff) | (Math.round(255*Math.min(1,Math.max(0,opacity)))<<24);
    }

    private void brush(int color) {
        paint.reset();
        paint.setAntiAlias(true);
        paint.setColor(color);
        paint.setStrokeCap(Paint.Cap.ROUND);
    }

    private void background() {
        RectF r=new RectF(1,1,w-1,h-1);
        int base=s.style==0?(light?0xffe6f3ff:0xff08182d):s.style==1?(light?0xfff5fbff:0xff151e30):s.style==3?(light?0xffeef4ff:Color.BLACK):
            (s.style==2 ? (light?WHITE:0xff202127) : (light?WHITE:Color.BLACK));
        brush(alpha(base,s.opacity/100f));
        canvas.drawRoundRect(r,s.radius,s.radius,paint);
        if(s.style>1 || s.opacity==0)return;
        brush(WHITE);
        paint.setShader(new LinearGradient(0,0,w,h,new int[]{0x52ffffff,0x08ffffff,0x02ffffff,0x29ffffff},null,Shader.TileMode.CLAMP));
        canvas.drawRoundRect(r,s.radius,s.radius,paint);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(1.2f);
        paint.setShader(new LinearGradient(0,0,w,h,new int[]{0xffffffff,0x3affffff,0x12ffffff,0xbaffffff},null,Shader.TileMode.CLAMP));
        canvas.drawRoundRect(r,s.radius,s.radius,paint);
    }

    private void text(String str,float x,float y,float size,float width,int color,boolean bold) {
        if(width<=0)return;
        spoken.append(str).append(". ");
        brush(color);
        paint.setTypeface(Typeface.create("sans-serif",bold?Typeface.BOLD:Typeface.NORMAL));
        paint.setTextSize(size*s.scale/100f);
        if(paint.measureText(str)>width)paint.setTextSize(Math.min(paint.getTextSize(), Math.max(9,paint.getTextSize()*width/paint.measureText(str))));
        if(!light && (s.opacity<55 || s.style==4))paint.setShadowLayer(2,0,.7f,0x99051428);
        String display=TextUtils.ellipsize(str,paint,width,TextUtils.TruncateAt.END).toString();
        canvas.drawText(display,x,y-(paint.ascent()+paint.descent())/2,paint);
    }

    private void ring(float x,float y,float radius,float progress,int color) {
        brush(track);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(Math.max(2.5f,radius*.16f));
        canvas.drawCircle(x,y,radius,paint);
        paint.setColor(color);
        canvas.drawArc(x-radius,y-radius,x+radius,y+radius,-90,360*Math.max(0,Math.min(1,progress)),false,paint);
    }

    private void bar(float x,float y,float width,float ratio,int color) {
        brush(track);
        canvas.drawRoundRect(x,y,width+x,y+4,2,2,paint);
        brush(color);
        canvas.drawRoundRect(x,y,x+width*Math.max(0,Math.min(1,ratio)),y+4,2,2,paint);
    }

    private void header(boolean food) {
        float cy=Math.min(23,h*.18f);
        if(w>=180) {
            brush(accent);
            paint.setStrokeWidth(2);
            canvas.save();
            canvas.translate(pad+9,cy);
            if(food) {
                paint.setStyle(Paint.Style.STROKE);
                canvas.drawArc(-8,-7,8,9,180,-180,false,paint);
                canvas.drawLine(-9,1,9,1,paint);
                canvas.drawLine(2,-2,7,-8,paint);
                canvas.drawLine(-4,-3,-4,-6,paint);
            } else {
                canvas.rotate(-35);
                canvas.drawLine(-9,0,9,0,paint);
                for(int i:new int[]{-1,1}){
                    canvas.drawLine(5*i,-6,5*i,6,paint);
                    canvas.drawLine(8*i,-3,8*i,3,paint);
                }
            }
            canvas.restore();
        }
        float start=pad+(w>=180?25:0);
        text(food?"Питание":"Тренировка",start,cy,13,w-start-39,ink,true);
        brush(muted);
        for(int n=-1;n<=1;n++)canvas.drawCircle(w-22+5*n,cy,1.55f,paint);
    }

    private void food(JSONObject data) {
        int used=data.optInt("calories"),goal=data.optInt("goal",2000);
        int left=goal-used;
        String main=String.valueOf(s.remaining?Math.abs(left):used);
        String caption=s.remaining?(left<0?"сверх цели":"осталось"):"съедено";
        boolean wide=!compact && s.details && s.style!=0 && s.style!=4;
        float mid=s.details&&!wide?h*.47f:h*.56f;
        float split=w*.455f;
        float end=wide?split-7:w-pad;
        float size=Math.min(38,h*.25f);
        if(compact && h<125)size=Math.min(21,size);
        float offset=0;
        if(wide && s.style==1 && h>=136 && w>=262) {
            float radius=Math.min(Math.min((end-pad)/2-2,h*.274f),53);
            float cx=(pad+end)/2;
            ring(cx,mid,radius,(float)used/Math.max(1,goal),accent);
            offset=(end-pad)/2-radius*.72f;
            size=Math.min(size,radius*.63f);
        }
        float x=pad+offset;
        float limit=end-x-offset;
        if(!wide && !compact) {
            text(main,x,mid,size,100,ink,true);
            float next=x+Math.min(100,paint.measureText(main))+9;
            text("ккал · "+caption,next,mid,13,w-next-pad,muted,false);
            if(w>=293)text(used+" из "+goal,w-104,h*.18f>23?23:h*.18f,12,69,muted,false);
        } else if(offset>0) {
            float cx=(pad+end)/2;
            centered(main,cx,mid-6,size,limit,ink,true);
            centered(caption,cx,mid+size*.5f,11,limit,muted,false);
            text(goal+" ккал",w-99,23,11,60,muted,false);
        } else {
            text(main,x,mid-size*.15f,size,limit,ink,true);
            text("ккал "+caption,x,mid+size*.53f,11,compact&&h<130?limit-21:limit,muted,false);
            if(wide && h>=135 && offset==0)text(used+" из "+goal,x,h-18,11,limit,accent,true);
        }
        if (s.details) {
            for(int i=0;i<3;i++){
                JSONObject m=data.optJSONObject(MACROS[i]);
                if(m==null)continue;
                int n=m.optInt("value"), target=m.optInt("goal");
                float ratio=target>0?(float)n/target:0;
                String amount=(m.optBoolean("partial")?"≥":"")+n;
                int color=(s.accent!=0 || i==0 || s.style==0 || s.style==4)?accent:i==1?
                    (light?0xffac5814:0xffffb35c):(light?0xff10775e:0xff74caff);
                if(wide) {
                    float y=h*.32f+(h*.49f)*i/2;
                    float span=w-46-split;
                    text(w<310?LABELS[i].substring(0,1):LABELS[i],split,y,11,span*.44f,muted,false);
                    text(amount+" / "+target+" г",split+span*.46f,y,11,span*.54f,ink,true);
                    bar(split,y+Math.min(10,h*.078f),span,ratio,color);
                } else {
                    float span=(w-pad-44)/3;
                    float start=pad+i*span, y=h*.81f;
                    if(w>=262 && h>=115) {
                        float r=Math.min(14,span*.142f);
                        ring(start+r,y,r,ratio,color);
                        text(LABELS[i],start+r*2+5,y-8,10,span-r*2-7,muted,false);
                        text(amount+" г",start+r*2+5,y+6,14,span-r*2-7,ink,true);
                    } else {
                    text(LABELS[i].substring(0,1),start,y-9,10,span-2,color,true);
                        text(amount,start,y+4,12,span-2,ink,true);
                        if(h>=124)bar(start,y+14,span-5,ratio,color);
                    }
                }
            }
        }
        brush(alpha(ink,.15f));
        canvas.drawCircle(w-23,h-23,16,paint);
        brush(ink);
        paint.setStrokeWidth(2);
        canvas.drawLine(w-29,h-23,w-17,h-23,paint);
        canvas.drawLine(w-23,h-29,w-23,h-17,paint);
    }

    private void gym(JSONObject data) {
        String state=data.optString("state");
        String title=data.optString("title");
        String label="Без программы",action="Открыть";
        int total=data.optInt("total"),done=data.optInt("done");
        boolean running="active".equals(state);
        if(running){
            label=total==0?"Без подходов":done+" из "+total+" подходов";
            action="Продолжить";
        } else if ("done".equals(state)){
            action="История";
            label=data.optInt("minutes")+" мин · "+done+" подх. · "+(data.optBoolean("partial")?"≥":"")+data.optInt("volume")+" кг";
        } else if ("plan".equals(state)){
            label="Сегодня · Неделя "+data.optInt("week");
            action="К плану";
        } else if ("rest".equals(state)){
            String[] date=data.optString("date").split("-");
            label="День отдыха";
            if(date.length==3)label+=" · "+date[2]+"."+date[1];
            action="Расписание";
        }
        boolean dial=running && total>0 && !compact && s.details;
        float span=w-2*pad-(dial?58:0);
        text(title,pad,h*(s.details?.39f:.48f),Math.min(24,h*.14f),span,ink,true);
        if(s.details)text(label,pad,h*.565f,13,span,muted,false);
        if(dial){
            float radius=Math.min(23,h*.14f);
            float x=w-pad-radius-2,y=h*.45f;
            ring(x,y,radius,(float)done/total,accent);
            percentage(Math.round(100f*done/total)+"%",x,y,radius);
        }
        float y=h*.815f;
        boolean solid=s.style==2 || s.style==1;
        if(s.style!=4) {
            brush(solid?(light?0xff254980:0xff4968b9):alpha(ink,.17f));
            float r=Math.min(21,h*.124f);
            canvas.drawRoundRect(pad,y-r,w-pad,y+r,r,r,paint);
            if(!solid){
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(.8f);
                paint.setColor(alpha(ink,.42f));
                canvas.drawRoundRect(pad,y-r,w-pad,y+r,r,r,paint);
            }
        }
        float width=Math.min(w-2*pad-8,action.length()*8.3f+17);
        centered(action+"  →",w/2f,y,14,width,solid?WHITE:ink,true);
    }

    private void percentage(String label,float x,float y,float radius) {
        spoken.append(label).append(". ");
        brush(ink);
        paint.setTypeface(Typeface.create("sans-serif",Typeface.BOLD));
        paint.setTextSize(12f*s.scale/100f);
        Rect glyphs=new Rect();
        paint.getTextBounds(label,0,label.length(),glyphs);
        float maxWidth=radius*1.52f;
        if(glyphs.width()>maxWidth){
            paint.setTextSize(paint.getTextSize()*maxWidth/glyphs.width());
            paint.getTextBounds(label,0,label.length(),glyphs);
        }
        // Align the visible digits and percent sign, independent of the font's descent.
        canvas.drawText(label,x-glyphs.exactCenterX(),y-glyphs.exactCenterY(),paint);
    }

    private void centered(String str,float x,float y,float size,float limit,int color,boolean bold) {
        brush(color);
        paint.setTypeface(Typeface.create("sans-serif",bold?Typeface.BOLD:Typeface.NORMAL));
        paint.setTextSize(size*s.scale/100f);
        float width=Math.min(limit,paint.measureText(str));
        text(str,x-width/2,y,size,limit,color,bold);
    }

    Bitmap draw(boolean food,JSONObject data,boolean signedIn) {
        background();
        header(food);
        if(data==null) {
            text(signedIn?"Обновить":"Войти",pad,h*.51f,19,w-2*pad,ink,true);
            text("Открыть Personal Hub",pad,h*.75f,12,w-2*pad,muted,false);
        } else if(food)food(data); else gym(data);
        return bitmap;
    }

    String description(){return spoken.toString();}
}
