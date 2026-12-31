package network.awai.murakumo;
import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import java.nio.charset.StandardCharsets;
/**
 * Test only (AWAI-5074): asks the engine of Murakumo fixed questions on a virtual device and measures one long answer.
 * check.mts builds it with the app's own Engine and CpuLibrary; no part of it is in the app.
 */
public final class EngineCheck extends Instrumentation {
 private static final String[] ASK={"What is the capital of Japan? Answer in one sentence.","What is 12 plus 30? Answer with the number only.","日本でいちばん高い山はどこですか。一文で答えてください。"};
 private String model;
 @Override public void onCreate(Bundle given){super.onCreate(given);model=given.getString("model");start();}
 @Override public void onStart(){
  Bundle out=new Bundle();
  try{
   out.putBoolean("loaded",Engine.load(model));
   for(int i=0;i<ASK.length;i++)out.putString("answer"+i,ask(ASK[i],64).trim());
   // A long answer, twice. The first one warms up.
   for(int i=0;i<3;i++){long from=System.nanoTime();ask("Write a long story about a fisherman.",200);double s=(System.nanoTime()-from)/1e9;if(i>0)out.putString("perSecond"+i,String.format(java.util.Locale.ROOT,"%.1f",Engine.tokens()/s));}
   Engine.release();
  }catch(Throwable e){out.putString("failed",e.toString());}
  finish(Activity.RESULT_OK,out);
 }
 private static String ask(String what,int tokens){Engine.prepare();return new String(Engine.generate(what.getBytes(StandardCharsets.UTF_8),tokens),StandardCharsets.UTF_8);}
}
