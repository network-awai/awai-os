package network.awai.home;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import org.json.JSONObject;

/**
 * Platform observations and bounded persistence. Never stores a PIN or identity credential.
 *
 * AWAI-4072: PC setup wizard mirrors the shared SetupWizard semantics (AWAI-3004)
 * but PC-adapted for keyboard/mouse and Ethernet. Settings APIs own locale,
 * validated connectivity, date/time and enrollment. The Itonami APK remains an
 * ordinary app and must not set Settings.Global.DEVICE_PROVISIONED or
 * Settings.Secure.user_setup_complete — SetupWizard owns the OS lifecycle.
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

    // AWAI-4683 Option B (DesignDecision awai-4683.setup-wizard-unification, inputsDigest 746a8d31...):
    // LineageSetupWizard owns welcome (0), language (1), network (2), date/time (3), privacy (5),
    // screen lock (6), and Agent access (device_specific) on PC. AwaiHome PC setup keeps only the
    // unique Awai steps: account (4) and done (7). Stage indices stay reserved for saved state.
    static boolean pcRetired(int stage){return stage==0||stage==1||stage==2||stage==3||stage==5||stage==6;}
    static int pcForward(int stage){while(stage<7&&pcRetired(stage))stage++;return stage;}
    static int pcBackward(int stage){int s=Math.max(0,stage-1);while(s>0&&pcRetired(s))s--;return pcRetired(s)?pcForward(0):s;}
    static boolean osSetupComplete(Context c){
        return android.provider.Settings.Secure.getInt(c.getContentResolver(),"user_setup_complete",0)==1;
    }
    private static boolean packageUpgraded(Context c){
        try{
            android.content.pm.PackageInfo info=c.getPackageManager().getPackageInfo(c.getPackageName(),0);
            return info.lastUpdateTime>info.firstInstallTime;
        }catch(Exception unavailable){return false;}
    }
    // Existing RC 147 installs upgrading to v26 with USER_SETUP_COMPLETE==1 skip the repeated
    // setup wizard immediately; Account linking remains available from Home via link-after-setup.
    private static void migrateLegacyPcSetup(Context c, SharedPreferences p){
        if(p.getBoolean("v26_migrated",false)||!osSetupComplete(c)) return;
        boolean hasLegacyState=p.getBoolean("complete",false)||p.contains("stage")||p.contains("account");
        if(!hasLegacyState&&!packageUpgraded(c)) return;
        String existing=p.getString("account","unlinked");
        String account=accountChoiceMade(existing)?existing:"deferred";
        p.edit().putBoolean("complete",true).putInt("stage",7).putString("account",account).putBoolean("v26_migrated",true).commit();
    }
    private static boolean accountChoiceMade(String account){
        return "deferred".equals(account)||"linked".equals(account);
    }

    static boolean isPc(Context c){
        try{
            if(c.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PC)) return true;
            if(c.getPackageManager().hasSystemFeature("android.hardware.type.pc")) return true;
            // AWAI-4358 D30: a device that started or finished the PC setup stays a PC. The size check used the window,
            // so a split-screen or small window (< 600 dp) turned a finished PC into a phone and showed Setup again.
            SharedPreferences pcSetup=c.getSharedPreferences("pc-setup-v1",0);
            if(pcSetup.getBoolean("complete",false)||pcSetup.getInt("stage",0)>0) return true;
            // Heuristic fallback: large display + no touchscreen. Measure the display (largest window), not this window.
            final int touchscreen = c.getResources().getConfiguration().touchscreen;
            final android.graphics.Rect display = c.getSystemService(android.view.WindowManager.class).getMaximumWindowMetrics().getBounds();
            final float density = c.getResources().getDisplayMetrics().density;
            final float smallestDp = Math.min(display.width(), display.height()) / density;
            return touchscreen == android.content.res.Configuration.TOUCHSCREEN_NOTOUCH
                || smallestDp > 600f;
        }catch(Exception e){ return false; }
    }

    static boolean hasEthernet(Context c){
        try{
            java.net.NetworkInterface nic = null;
            for(java.util.Enumeration<java.net.NetworkInterface> e = java.net.NetworkInterface.getNetworkInterfaces(); e.hasMoreElements();){
                java.net.NetworkInterface i = e.nextElement();
                String n = i.getName().toLowerCase();
                if(n.startsWith("eth") || n.startsWith("enp") || n.startsWith("eno")){ nic = i; break; }
            }
            return nic != null;
        }catch(Exception e){ return false; }
    }

    private SetupPlatform() {}

    /** AWAI-4358 D41: Agent access is on when Wireless debugging is on (network.awai.agentaccess sets adb_wifi_enabled).
     *  The setup snapshots never carried it, so the Ready step said "Off" while an agent was connected (609cbf). */
    static boolean agentAccessEnabled(Context c){ return android.provider.Settings.Global.getInt(c.getContentResolver(),"adb_wifi_enabled",0)==1; }
    public static JSONObject snapshot(Context c) throws Exception {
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
        o.put("identityEnrollment",true);o.put("agentAccessEnabled",agentAccessEnabled(c));o.put("osProvisioning",false);
        return o;
    }

    /** A PC and a phone keep their setup in separate records; one of the two says "linked" after linking. */
    static boolean linked(Context c) {
        return "linked".equals(c.getSharedPreferences("pc-setup-v1",0).getString("account",null))
                || "linked".equals(c.getSharedPreferences("android-setup-v1",0).getString("account",null));
    }

    /** The link of an account is over, and no other one took its place. */
    static boolean linkEnded(Context c) {
        return !linked(c) && (c.getSharedPreferences("pc-setup-v1",0).getBoolean("link-ended",false)
                || c.getSharedPreferences("android-setup-v1",0).getBoolean("link-ended",false));
    }

    /** PC snapshot: same readback model; duplicated OS stages are retired under Option B (AWAI-4683). */
    public static JSONObject pcSnapshot(Context c) throws Exception {
        SharedPreferences p=c.getSharedPreferences("pc-setup-v1",0);
        migrateLegacyPcSetup(c,p);
        ConnectivityManager cm=c.getSystemService(ConnectivityManager.class);
        NetworkCapabilities n=cm.getNetworkCapabilities(cm.getActiveNetwork());
        boolean connected=n!=null;
        boolean validated=connected&&n.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        boolean captive = connected && n.hasCapability(NetworkCapabilities.NET_CAPABILITY_CAPTIVE_PORTAL);
        boolean metered = cm.isActiveNetworkMetered();
        boolean secure=c.getSystemService(KeyguardManager.class).isDeviceSecure();
        String account=p.getString("account","unlinked");
        boolean migratedComplete=p.getBoolean("v26_migrated",false)&&p.getBoolean("complete",false)&&osSetupComplete(c);
        boolean complete=migratedComplete||(p.getBoolean("complete",false)&&secure);
        int rawStage=Math.max(0,Math.min(7,p.getInt("stage",0)));
        int stage=complete?7:pcForward(rawStage);
        // Earlier versions could save the final page before the account choice.
        if(!complete&&stage>4&&!accountChoiceMade(account)) stage=4;
        JSONObject o=new JSONObject();
        o.put("stage",stage);
        o.put("complete",complete);
        o.put("connected",connected);o.put("validated",validated);o.put("captive",captive);o.put("metered",metered);
        o.put("secure",secure);
        o.put("account",account);
        // The browser that can approve a link is itself closed until an age group is set (AWAI-181).
        o.put("browserApproval",network.awai.platform.AccountGate.canLaunch(c,"network.awai.burauza"));
        // WebView UI decides language/timezone strings; platform readback is the truth.
        o.put("timeZone",java.util.TimeZone.getDefault().getID());
        boolean pc = isPc(c);
        // codex:awaios-polyglot-osdk: locale and the PC capabilities go out through the generated HomeDevice.
        java.util.Map<String,Object> device=new java.util.HashMap<>();
        device.put("locale",c.getResources().getConfiguration().getLocales().get(0).toLanguageTag());
        device.put("isPC",pc);
        device.put("hasEthernet",hasEthernet(c));
        device.put("hasWifi",c.getPackageManager().hasSystemFeature(PackageManager.FEATURE_WIFI));
        java.util.Map<String,Object> wire=network.awai.platform.HomeObjects.deviceWire(network.awai.platform.HomeObjects.device(device));
        for(String k:new String[]{"locale","isPC","hasEthernet","hasWifi"})o.put(k,wire.get(k));
        o.put("hasTethering",c.getPackageManager().hasSystemFeature(PackageManager.FEATURE_TELEPHONY));
        // Honesty gates for the PC wizard:
        o.put("identityEnrollment",true);o.put("agentAccessEnabled",agentAccessEnabled(c));
        o.put("osProvisioning",false); // never set DEVICE_PROVISIONED / user_setup_complete
        o.put("profileTransferUnavailable",true);
        String transferNote=network.awai.platform.Strings.get(c,"home_setup_profile_transfer_note");
        if("home_setup_profile_transfer_note".equals(transferNote)){
            String lang=c.getResources().getConfiguration().getLocales().get(0).getLanguage();
            transferNote="ja".equals(lang)
                ?"プロフィールの転送はまだ利用できません。この端末で続けるか、あとで設定してください。"
                :"Profile transfer is not available yet. Continue on this device or set it up later.";
        }
        o.put("profileTransferNote",transferNote);
        return o;
    }

    private static Boolean relink(JSONObject state, SharedPreferences.Editor edit, String action, int stage) throws Exception {
        String account = state.getString("account");
        boolean complete = state.getBoolean("complete");
        if ("relink".equals(action) && "linked".equals(account)) {
            LaunchAge.forget(); // the next account may be somebody else's
            edit.putBoolean("link-ended",true);
            if (complete) return edit.putString("account","deferred").commit();
            return edit.putInt("stage",4).putBoolean("complete",false).putString("account","unlinked").commit();
        }
        if ("link-after-setup".equals(action) && stage == 7 && complete && "deferred".equals(account))
            return edit.putString("account","linked").remove("link-ended").commit();
        return null;
    }

    public static synchronized boolean transition(Context c,String action,int expected) {
        try {
            JSONObject s=snapshot(c);int stage=s.getInt("stage");
            if(expected!=stage)return false;
            SharedPreferences.Editor e=c.getSharedPreferences("android-setup-v1",0).edit();
            Boolean linked = relink(s, e, action, stage);
            if (linked != null) return linked;
            if(s.getBoolean("complete"))return false;
            if("back".equals(action)&&stage>0)e.putInt("stage",backward(stage-1));
            else if("defer".equals(action)&&stage==4)e.putString("account","deferred").putInt("stage",5);
            else if("linked".equals(action)&&stage==4)e.putString("account","linked").remove("link-ended").putInt("stage",5);
            else if("next".equals(action)&&stage>=0&&stage<7) {
                if(stage==4)return false;
                e.putInt("stage",forward(stage+1));
            } else if("finish".equals(action)&&stage==7&&s.getBoolean("secure")&&("deferred".equals(s.getString("account"))||"linked".equals(s.getString("account"))))
                e.putBoolean("complete",true);
            else return false;
            return e.commit();
        } catch(Exception unavailable) { return false; }
    }

    /** PC transition: duplicated OS stages are retired under Option B (AWAI-4683), leaving account (4) and done (7). */
    public static synchronized boolean pcTransition(Context c,String action,int expected) {
        try{
            JSONObject s=pcSnapshot(c);int stage=s.getInt("stage");
            if(expected!=stage) return false;
            SharedPreferences.Editor e=c.getSharedPreferences("pc-setup-v1",0).edit();
            // AWAI-4358 D95: the PC lacked this case, so a linked account whose sign-in could no longer be verified (it
            // expires) left Home as one error line for good. As on the phone: Home opens, with the account not linked.
            if("relink".equals(action)&&"linked".equals(s.getString("account"))) {
                LaunchAge.forget(); // the next account may be somebody else's
                e.putBoolean("link-ended",true);
                if(s.getBoolean("complete"))return e.putString("account","deferred").commit();
                return e.putInt("stage",4).putBoolean("complete",false).putString("account","unlinked").commit();
            }
            // AWAI-4358 D96: the PC lacked this case too, so "Link account" in a finished setup always failed at the last step.
            if("link-after-setup".equals(action)&&stage==7&&s.getBoolean("complete")
                    &&"deferred".equals(s.getString("account")))
                return e.putString("account","linked").remove("link-ended").commit();
            if(s.getBoolean("complete")) return false;
            if("back".equals(action)){
                if(stage<=pcForward(0)) return false;
                e.putInt("stage",pcBackward(stage));
            } else if("defer".equals(action)&&stage==4){
                e.putString("account","deferred").putInt("stage",pcForward(5));
            } else if("linked".equals(action)&&stage==4){
                e.putString("account","linked").remove("link-ended").putInt("stage",pcForward(5));
            } else if("next".equals(action)){
                // Account (4) never auto-advances; must be explicit defer/linked.
                if(stage==4) return false;
                if(stage<0||stage>=7) return false;
                // For network (2), require observed state — allow skip only via explicit offline.
                // The web layer sets "next" only when validated/connected is observed or after
                // Settings visit; the native readback is the gate.
                e.putInt("stage",pcForward(stage+1));
            } else if("finish".equals(action)){
                if(stage!=7) return false;
                if(!s.getBoolean("secure")) return false;
                if(!accountChoiceMade(s.getString("account"))) return false;
                e.putBoolean("complete",true);
            } else return false;
            return e.commit();
        }catch(Exception ex){ return false; }
    }
}
