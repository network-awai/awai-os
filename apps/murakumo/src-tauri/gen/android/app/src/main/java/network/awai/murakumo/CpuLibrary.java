package network.awai.murakumo;
import android.util.Log;
/**
 * Lets the engine pick its CPU library on x86_64 and says in the log which one it is (AWAI-5074). It runs when the
 * engine is loaded, before there is a prompt or a model, and writes one of three fixed sentences and nothing else.
 */
final class CpuLibrary {
 private static native int choose();
 static void use(){
  int used;
  // arm64 has one CPU library and no such function.
  try{used=choose();}catch(LinkageError e){return;}
  if(used==0)Log.i("MurakumoCpu","fast CPU library (AVX2)");
  else if(used==1)Log.i("MurakumoCpu","plain CPU library: this CPU has no AVX2");
  else Log.w("MurakumoCpu","plain CPU library: the fast one did not load");
 }
 private CpuLibrary(){}
}
