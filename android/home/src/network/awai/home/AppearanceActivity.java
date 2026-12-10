package network.awai.home;

import android.app.Activity;
import android.app.WallpaperManager;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.BitmapFactory;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.WindowInsets;
import android.widget.*;
import java.io.InputStream;
import network.awai.platform.Strings;
import network.awai.systembars.SystemBars;

/** Local appearance settings. Android SystemUI exclusively owns credentials and unlock.
 *  AWAI-4072: PC desktop shows Awai original on home + lock and exposes screensaver. */
public final class AppearanceActivity extends Activity {
    private int dp(int value){return Math.round(value*getResources().getDisplayMetrics().density);}
    private String str(String key){return Strings.get(this, key);}
    // AWAI-4358 D28: Awai palette (build.py writes awai_* colours for light and dark) instead of the default grey widgets.
    private int color(String name,int fallback){int id=getResources().getIdentifier("awai_"+name,"color",getPackageName());return id==0?fallback:getColor(id);}
    private void text(LinearLayout page,String value,int size){TextView t=new TextView(this);t.setText(value);t.setTextSize(size);t.setPadding(0,dp(8),0,dp(8));
        t.setTextColor(size>=22?color("text",0xff182332):color("muted",0xff485c74));if(size>=22)t.setAccessibilityHeading(true);page.addView(t);}
    private enum Kind{PRIMARY,TONAL,TEXT}
    private void action(LinearLayout page,String title,Kind kind,View.OnClickListener click){Button b=new Button(this);b.setText(title);b.setAllCaps(false);b.setMinHeight(dp(56));b.setTextSize(16);
        b.setStateListAnimator(null);b.setElevation(0);b.setPadding(dp(24),0,dp(24),0);
        android.graphics.drawable.GradientDrawable shape=new android.graphics.drawable.GradientDrawable();shape.setCornerRadius(dp(28));
        int fill=kind==Kind.PRIMARY?color("primary",0xff1e50a2):kind==Kind.TONAL?color("container",0xffe1eaff):0;shape.setColor(fill);
        b.setBackground(new android.graphics.drawable.RippleDrawable(android.content.res.ColorStateList.valueOf(0x33808080),shape,shape));
        b.setTextColor(kind==Kind.PRIMARY?color("on_primary",0xffffffff):kind==Kind.TONAL?color("text",0xff182332):color("primary",0xff1e50a2));
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(kind==Kind.TEXT?-2:-1,-2);lp.topMargin=dp(8);lp.bottomMargin=dp(8);b.setOnClickListener(click);page.addView(b,lp);}
    private void settings(Intent intent){try{startActivity(intent);}catch(Exception unavailable){Toast.makeText(this,str("home_appearance_settings_unavailable"),Toast.LENGTH_LONG).show();}}
    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        getWindow().setDecorFitsSystemWindows(false);
        SystemBars.applyForUiMode(this, getResources().getConfiguration());
        ScrollView scroll=new ScrollView(this);
        int bgId=getResources().getIdentifier("awai_background","color",getPackageName());
        if(bgId!=0)scroll.setBackgroundColor(getColor(bgId));
        scroll.setClipToPadding(false);
        scroll.setOnApplyWindowInsetsListener((view, insets)->{
            android.graphics.Insets bars=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout());
            view.setPadding(bars.left,bars.top,bars.right,bars.bottom);
            return insets;
        });
        LinearLayout page=new LinearLayout(this);page.setOrientation(LinearLayout.VERTICAL);page.setPadding(dp(24),dp(16),dp(24),dp(24));scroll.addView(page);setContentView(scroll);
        action(page,str("home_appearance_back"),Kind.TEXT,v->finish());
        text(page,str("home_appearance_title"),28);text(page,str("home_appearance_tagline"),16);
        ImageView image=new ImageView(this);image.setAdjustViewBounds(true);image.setScaleType(ImageView.ScaleType.CENTER_CROP);
        try(InputStream in=getAssets().open("assets/awai-original-source-wallpaper.png")){image.setImageBitmap(BitmapFactory.decodeStream(in));}catch(Exception ignored){}
        page.addView(image,new LinearLayout.LayoutParams(-1,dp(180)));
        text(page,str("home_appearance_desktop_heading"),22);text(page,str("home_appearance_desktop_body"),16);
        TextView status=new TextView(this);status.setTextColor(color("text",0xff182332));status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        action(page,str("home_appearance_apply_wallpaper"),Kind.PRIMARY,v->{
            v.setEnabled(false);
            new Thread(()->{
                String result;
                WallpaperManager manager=WallpaperManager.getInstance(this);
                try(InputStream in=getAssets().open("assets/awai-original-source-wallpaper.png")){
                    if(!manager.isWallpaperSupported()||!manager.isSetWallpaperAllowed())throw new IllegalStateException();
                    manager.setStream(in,null,false,WallpaperManager.FLAG_SYSTEM|WallpaperManager.FLAG_LOCK);
                    result=str("home_appearance_wallpaper_applied");
                }catch(Exception error){result=str("home_appearance_wallpaper_failed");}
                final String message=result;runOnUiThread(()->{status.setText(message);v.setEnabled(true);});
            },"awai-desktop-wallpaper").start();
        });page.addView(status);
        text(page,str("home_appearance_clock_heading"),22);text(page,str("home_appearance_clock_body"),16);
        action(page,str("home_appearance_wallpaper_style"),Kind.TONAL,v->settings(new Intent(Intent.ACTION_SET_WALLPAPER)));
        action(page,str("home_appearance_screensaver"),Kind.TONAL,v->settings(new Intent(Settings.ACTION_DREAM_SETTINGS)));
        action(page,str("home_appearance_screen_lock"),Kind.TONAL,v->settings(new Intent(Settings.ACTION_SECURITY_SETTINGS)));
        action(page,str("home_appearance_android_settings"),Kind.TONAL,v->settings(new Intent(Settings.ACTION_SETTINGS)));
    }
    @Override public void onConfigurationChanged(Configuration next){
        super.onConfigurationChanged(next);
        SystemBars.applyForUiMode(this, next);
    }
}
