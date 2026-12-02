package network.awai.home;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import org.json.JSONObject;

/**
 * Platform observations and bounded persistence. Never stores a PIN or identity credential.
 *
 * #425: one setup flow for every device. Phones and PCs see the same steps; only the
 * WebView layout adapts to the screen size. Settings APIs own locale, connectivity,
 * date/time and the screen lock. The Itonami APK remains an ordinary app and must not
 * set Settings.Global.DEVICE_PROVISIONED or Settings.Secure.user_setup_complete —
 * SetupWizard owns the OS lifecycle.
 *
 * Profile transfer is honestly unavailable until account handover lands:
 * existing APIs allow only defer or sign-in linking; no copy promise.
 */
public final class SetupPlatform {
    // AOSP setup owns language (1), network (2), date/time (3) and screen lock (6)
    // on mobile: their indices stay reserved so saved progress keeps its meaning.
    static boolean retired(int stage){return stage==1||stage==2||stage==3||stage==6;}
    static int forward(int stage){while(retired(stage))stage++;return stage;}
    static int backward(int stage){while(stage>0&&retired(stage))stage--;return stage;}

    // Progress from the retired PC wizard (AWAI-4072, prefs "pc-setup-v1"; same stage
    // indices) is adopted once, only while this flow has no saved progress of its own.
    // Completion, the account choice and the Android screen-lock gate are kept;
    // pc-setup-v1 itself is never modified.
    static synchronized void adoptRetiredPcProgress(Context c){
        SharedPreferences shared=c.getSharedPreferences("android-setup-v1",0);
        if(shared.contains("stage")||shared.contains("complete")||shared.contains("account"))return;
        SharedPreferences pc=c.getSharedPreferences("pc-setup-v1",0);
        if(!pc.contains("stage")&&!pc.contains("complete")&&!pc.contains("account"))return;
        String account=pc.getString("account","unlinked");
        if(!"deferred".equals(account)&&!"linked".equals(account))account="unlinked";
        boolean complete=pc.getBoolean("complete",false)&&!"unlinked".equals(account);
        int stage=Math.max(0,Math.min(7,pc.getInt("stage",0)));
        // Without an explicit account choice, resume no later than the account step.
        if(!complete&&"unlinked".equals(account)&&stage>4)stage=4;
        shared.edit().putInt("stage",forward(stage)).putBoolean("complete",complete)
            .putString("account",account).putString("adoptedFrom","pc-setup-v1").commit();
    }

    private SetupPlatform() {}

    public static JSONObject snapshot(Context c) throws Exception {
        adoptRetiredPcProgress(c);
        SharedPreferences p=c.getSharedPreferences("android-setup-v1",0);
        ConnectivityManager cm=c.getSystemService(ConnectivityManager.class);
        NetworkCapabilities n=cm.getNetworkCapabilities(cm.getActiveNetwork());
        boolean connected=n!=null;
        boolean validated=connected&&n.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        boolean secure=c.getSystemService(KeyguardManager.class).isDeviceSecure();
        JSONObject o=new JSONObject();
        // A saved retired stage resumes at the next remaining one.
        int stage=forward(p.getInt("stage",0));
        o.put("stage",stage);o.put("complete",p.getBoolean("complete",false)&&secure);
        o.put("connected",connected);o.put("validated",validated);
        o.put("captive",connected&&n.hasCapability(NetworkCapabilities.NET_CAPABILITY_CAPTIVE_PORTAL));
        o.put("secure",secure);
        // Flow marker only. Browser must reverify the saved awai.link.v1 proof
        // against its non-exportable device key before treating this as identity.
        o.put("account",p.getString("account","unlinked"));
        o.put("locale",c.getResources().getConfiguration().getLocales().get(0).toLanguageTag());
        o.put("timeZone",java.util.TimeZone.getDefault().getID());
        o.put("identityEnrollment",true);o.put("osProvisioning",false);
        return o;
    }

    public static synchronized boolean transition(Context c,String action,int expected) {
        try {
            JSONObject s=snapshot(c);int stage=s.getInt("stage");
            if(expected!=stage)return false;
            SharedPreferences.Editor e=c.getSharedPreferences("android-setup-v1",0).edit();
            if("relink".equals(action)&&"linked".equals(s.getString("account"))) {
                if(s.getBoolean("complete"))return e.putString("account","deferred").commit();
                return e.putInt("stage",4).putBoolean("complete",false).putString("account","unlinked").commit();
            }
            if("link-after-setup".equals(action)&&stage==7&&s.getBoolean("complete")
                    &&"deferred".equals(s.getString("account")))
                return e.putString("account","linked").commit();
            if(s.getBoolean("complete"))return false;
            if("back".equals(action)&&stage>0)e.putInt("stage",backward(stage-1));
            else if("defer".equals(action)&&stage==4)e.putString("account","deferred").putInt("stage",5);
            else if("linked".equals(action)&&stage==4)e.putString("account","linked").putInt("stage",5);
            else if("next".equals(action)&&stage>=0&&stage<7) {
                if(stage==4)return false;
                e.putInt("stage",forward(stage+1));
            } else if("finish".equals(action)&&stage==7&&s.getBoolean("secure")&&("deferred".equals(s.getString("account"))||"linked".equals(s.getString("account"))))
                e.putBoolean("complete",true);
            else return false;
            return e.commit();
        } catch(Exception unavailable) { return false; }
    }
}
