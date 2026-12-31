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
    private WallpaperApply wallpaper;
    private AccountPreferences account;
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
        android.graphics.drawable.GradientDrawable mask=new android.graphics.drawable.GradientDrawable();mask.setCornerRadius(dp(28));mask.setColor(0xffffffff);
        b.setBackground(new android.graphics.drawable.RippleDrawable(android.content.res.ColorStateList.valueOf(0x33808080),shape,mask));b.setForeground(focusRing());
        b.setTextColor(kind==Kind.PRIMARY?color("on_primary",0xffffffff):kind==Kind.TONAL?color("text",0xff182332):color("primary",0xff1e50a2));
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(kind==Kind.TEXT?-2:-1,-2);lp.topMargin=dp(8);lp.bottomMargin=dp(8);b.setOnClickListener(click);page.addView(b,lp);}
    // AWAI-4358 D100: the same focus ring as the web pages (3dp primary, then a gap). The ripple's 20% grey was all a keyboard
    // user got: hardly visible on the blue button, and nothing at all on Back, whose mask was the transparent fill.
    private android.graphics.drawable.Drawable focusRing(){
        android.graphics.drawable.GradientDrawable ring=new android.graphics.drawable.GradientDrawable(),gap=new android.graphics.drawable.GradientDrawable();
        ring.setCornerRadius(dp(28));ring.setStroke(dp(3),color("primary",0xff1e50a2));
        gap.setCornerRadius(dp(25));gap.setStroke(dp(3),color("background",0xffffffff));
        android.graphics.drawable.LayerDrawable both=new android.graphics.drawable.LayerDrawable(new android.graphics.drawable.Drawable[]{ring,gap});both.setLayerInset(1,dp(3),dp(3),dp(3),dp(3));
        android.graphics.drawable.StateListDrawable states=new android.graphics.drawable.StateListDrawable();states.addState(new int[]{android.R.attr.state_focused},both);return states;
    }
    private void settings(Intent intent){try{startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));}catch(Exception unavailable){Toast.makeText(this,str("home_appearance_settings_unavailable"),Toast.LENGTH_LONG).show();}}
    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        Object kept=getLastNonConfigurationInstance();
        wallpaper=kept instanceof WallpaperApply?(WallpaperApply)kept:new WallpaperApply();
        getWindow().setDecorFitsSystemWindows(false);
        SystemBars.applyForUiMode(this, getResources().getConfiguration());
        ScrollView scroll=new ScrollView(this);scroll.setDefaultFocusHighlightEnabled(false); // it takes the first focus, and Android would tint the whole page
        // AWAI-4358 D100: the insets go on a frame around the scroller. As the scroller's own padding they were not counted when
        // it scrolled to the focused button, which stayed behind the taskbar, and the page ran under the status bar's clock.
        FrameLayout frame=new FrameLayout(this);
        int bgId=getResources().getIdentifier("awai_background","color",getPackageName());
        if(bgId!=0)frame.setBackgroundColor(getColor(bgId));
        frame.setOnApplyWindowInsetsListener((view, insets)->{
            android.graphics.Insets bars=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout());
            view.setPadding(bars.left,bars.top,bars.right,bars.bottom);
            return insets;
        });
        LinearLayout page=new LinearLayout(this);page.setOrientation(LinearLayout.VERTICAL);page.setPadding(dp(24),dp(16),dp(24),dp(24));scroll.addView(page);frame.addView(scroll,new FrameLayout.LayoutParams(-1,-1));setContentView(frame);
        action(page,str("home_appearance_back"),Kind.TEXT,v->finish());
        text(page,str("home_appearance_title"),28);text(page,str("home_appearance_tagline"),16);
        account = new AccountPreferences(this);
        action(page, AccountPreferences.title(this), Kind.TONAL, v -> account.open(null));
        ImageView image=new ImageView(this);image.setAdjustViewBounds(true);image.setScaleType(ImageView.ScaleType.CENTER_CROP);
        try(InputStream in=getAssets().open("assets/awai-original-source-wallpaper.png")){image.setImageBitmap(BitmapFactory.decodeStream(in));}catch(Exception ignored){}
        page.addView(image,new LinearLayout.LayoutParams(-1,dp(180)));
        text(page,str("home_appearance_desktop_heading"),22);text(page,str("home_appearance_desktop_body"),16);
        TextView status=new TextView(this);status.setTextColor(color("text",0xff182332));status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        action(page,str("home_appearance_apply_wallpaper"),Kind.PRIMARY,v->{
            // AWAI-4358 D103: disabling the button took the keyboard's focus to Back, so the next Enter left the screen.
            if(!wallpaper.start())return;
            status.setText("");
            final WallpaperApply request=wallpaper;
            new Thread(()->{
                String result; // a string key
                WallpaperManager manager=WallpaperManager.getInstance(this);
                try(InputStream in=getAssets().open("assets/awai-original-source-wallpaper.png")){
                    if(!manager.isWallpaperSupported()||!manager.isSetWallpaperAllowed())throw new IllegalStateException();
                    manager.setStream(in,null,false,WallpaperManager.FLAG_SYSTEM|WallpaperManager.FLAG_LOCK);
                    result="home_appearance_wallpaper_applied";
                }catch(Exception error){result="home_appearance_wallpaper_failed";}
                final String key=result;runOnUiThread(()->request.finish(key));
            },"awai-desktop-wallpaper").start();
        });page.addView(status);
        // S67-D1: the new wallpaper changes the system colours and Android recreates this screen, before or after the result.
        wallpaper.attach(()->{
            status.setText(str(wallpaper.result()));
            // The message is under the button, below the fold on a 1280x800 screen. Delayed, so its new height is known.
            status.postDelayed(()->status.requestRectangleOnScreen(new android.graphics.Rect(0,0,status.getWidth(),status.getHeight())),100);
        });
        text(page,str("home_appearance_clock_heading"),22);text(page,str("home_appearance_clock_body"),16);
        action(page,str("home_appearance_wallpaper_style"),Kind.TONAL,v->settings(new Intent(Intent.ACTION_SET_WALLPAPER)));
        action(page,str("home_appearance_screensaver"),Kind.TONAL,v->settings(new Intent(Settings.ACTION_DREAM_SETTINGS)));
        action(page,str("home_appearance_screen_lock"),Kind.TONAL,v->settings(new Intent(Settings.ACTION_SECURITY_SETTINGS)));
        action(page,str("home_appearance_android_settings"),Kind.TONAL,v->settings(new Intent(Settings.ACTION_SETTINGS)));
    }
    @Override protected void onActivityResult(int request,int result,Intent data){if(!account.receive(request,result))super.onActivityResult(request,result,data);}
    @Override public Object onRetainNonConfigurationInstance(){return wallpaper;}
    @Override protected void onDestroy(){wallpaper.detach();super.onDestroy();}
    @Override public void onConfigurationChanged(Configuration next){
        super.onConfigurationChanged(next);
        SystemBars.applyForUiMode(this, next);
    }
}
