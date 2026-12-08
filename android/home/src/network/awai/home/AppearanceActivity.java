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
    private void text(LinearLayout page,String value,int size){TextView t=new TextView(this);t.setText(value);t.setTextSize(size);t.setPadding(0,dp(8),0,dp(8));page.addView(t);}
    private void action(LinearLayout page,String title,View.OnClickListener click){Button b=new Button(this);b.setText(title);b.setAllCaps(false);b.setMinHeight(dp(56));b.setOnClickListener(click);page.addView(b,new LinearLayout.LayoutParams(-1,-2));}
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
        action(page,str("home_appearance_back"),v->finish());
        text(page,str("home_appearance_title"),28);text(page,str("home_appearance_tagline"),16);
        ImageView image=new ImageView(this);image.setAdjustViewBounds(true);image.setScaleType(ImageView.ScaleType.CENTER_CROP);
        try(InputStream in=getAssets().open("assets/awai-original-source-wallpaper.png")){image.setImageBitmap(BitmapFactory.decodeStream(in));}catch(Exception ignored){}
        page.addView(image,new LinearLayout.LayoutParams(-1,dp(180)));
        text(page,str("home_appearance_desktop_heading"),22);text(page,str("home_appearance_desktop_body"),16);
        TextView status=new TextView(this);status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        action(page,str("home_appearance_apply_wallpaper"),v->{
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
        action(page,str("home_appearance_wallpaper_style"),v->settings(new Intent(Intent.ACTION_SET_WALLPAPER)));
        action(page,str("home_appearance_screensaver"),v->settings(new Intent(Settings.ACTION_DREAM_SETTINGS)));
        action(page,str("home_appearance_screen_lock"),v->settings(new Intent(Settings.ACTION_SECURITY_SETTINGS)));
        action(page,str("home_appearance_android_settings"),v->settings(new Intent(Settings.ACTION_SETTINGS)));
    }
    @Override public void onConfigurationChanged(Configuration next){
        super.onConfigurationChanged(next);
        SystemBars.applyForUiMode(this, next);
    }
}
