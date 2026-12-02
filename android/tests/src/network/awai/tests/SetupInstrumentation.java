package network.awai.tests;
import android.app.Instrumentation;
import android.content.Context;
import android.os.Bundle;
import org.json.JSONObject;

/** Run ONLY on the task's disposable emulator. It resets this test installation's setup progress. */
public final class SetupInstrumentation extends Instrumentation {
    private int assertions;
    private void check(boolean ok,String label){assertions++;if(!ok)throw new AssertionError(label);}
    private boolean move(Context c,String action,int stage)throws Exception{
        return (Boolean)Class.forName("network.awai.home.SetupPlatform").getMethod("transition",Context.class,String.class,int.class).invoke(null,c,action,stage);
    }
    private JSONObject snap(Context c)throws Exception{
        return (JSONObject)Class.forName("network.awai.home.SetupPlatform").getMethod("snapshot",Context.class).invoke(null,c);
    }
    @Override public void onCreate(Bundle args){super.onCreate(args);if(!"disposable-emulator".equals(args.getString("scope")))throw new SecurityException("explicit disposable scope required");start();}
    @Override public void onStart(){Bundle result=new Bundle();Context c=getTargetContext();int resultCode=-1;try{
        check(android.os.Build.HARDWARE.contains("ranchu"),"emulator only");
        c.getSharedPreferences("pc-setup-v1",0).edit().clear().commit();
        c.getSharedPreferences("android-setup-v1",0).edit().clear().commit();
        check(!move(c,"finish",0),"no premature completion");
        check(!move(c,"next",4),"stale step refuses");
        check(!move(c,"enroll",0),"unknown operation refuses");
        check(move(c,"next",0),"welcome goes straight to account");
        check(!move(c,"next",1)&&!move(c,"next",3)&&!move(c,"offline",4),"no language, network or date/time step");
        check(move(c,"back",4)&&move(c,"next",0),"back from account returns to welcome");
        c.getSharedPreferences("android-setup-v1",0).edit().putInt("stage",2).commit();
        check(!move(c,"next",2),"saved retired stage is not addressable");
        check(!move(c,"next",4),"no fabricated account");
        check(move(c,"defer",4)&&move(c,"next",5),"explicit defer then privacy");
        JSONObject s=(JSONObject)Class.forName("network.awai.home.SetupPlatform").getMethod("snapshot",Context.class).invoke(null,c);
        check(!move(c,"next",6),"no lock step");
        if(!s.getBoolean("secure"))check(!move(c,"finish",7),"no completion without an Android screen lock");
        check(s.getBoolean("identityEnrollment")&&!s.getBoolean("osProvisioning"),"link client is not privileged provisioning");
        // #425: one flow on every screen size. Progress from the retired PC wizard is adopted
        // once, only when this flow has none; pc-setup-v1 itself stays untouched.
        c.getSharedPreferences("android-setup-v1",0).edit().clear().commit();
        c.getSharedPreferences("pc-setup-v1",0).edit().clear().putInt("stage",7).putString("account","unlinked").commit();
        s=snap(c);
        check(s.getInt("stage")==4&&!s.getBoolean("complete")&&"unlinked".equals(s.getString("account")),"retired PC progress without an account choice resumes at the account step");
        check(!s.has("isPC"),"no device type in the setup snapshot");
        check(c.getSharedPreferences("pc-setup-v1",0).getInt("stage",-1)==7,"retired PC prefs untouched");
        c.getSharedPreferences("android-setup-v1",0).edit().clear().commit();
        c.getSharedPreferences("pc-setup-v1",0).edit().clear().putInt("stage",7).putString("account","deferred").putBoolean("complete",true).commit();
        s=snap(c);
        check(s.getInt("stage")==7&&"deferred".equals(s.getString("account")),"completed PC setup keeps its account choice");
        check(s.getBoolean("complete")==s.getBoolean("secure"),"completion still requires an Android screen lock");
        c.getSharedPreferences("pc-setup-v1",0).edit().putInt("stage",2).putBoolean("complete",false).commit();
        check(snap(c).getInt("stage")==7,"adoption happens once; later PC prefs are ignored");
        result.putString("stream","Android setup boundary: "+assertions+" assertions passed\n");
    }catch(Throwable e){result.putString("stream","FAIL "+e.toString());resultCode=0;}
    finally{c.getSharedPreferences("android-setup-v1",0).edit().clear().commit();c.getSharedPreferences("pc-setup-v1",0).edit().clear().commit();}
    finish(resultCode,result);}}
