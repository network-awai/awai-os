package network.awai.murakumo
import android.app.Activity
import android.content.Intent
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Plugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject

@TauriPlugin
class InferencePlugin(private val owner:Activity):Plugin(owner){
 private data class PendingBrokerRequest(val prompt:String,val maxTokens:Int,val modelId:String,val brokerEpoch:Long)
 private data class PendingBrokerUnload(val modelId:String,val brokerEpoch:Long)
 @Volatile private var pendingBrokerUnload:PendingBrokerUnload?=null
 @Volatile private var importing:String?=null
 @Volatile private var pendingBroker:PendingBrokerRequest?=null
 @Volatile private var attachedWebView:WebView?=null

 override fun load(webView:WebView){
  super.load(webView)
  attachedWebView=webView
  BinderBrokerBridge.setDisconnectListener{
   pendingBroker=null
   pendingBrokerUnload=null
   dispatchBrokerEvent("awai-broker-disconnected")
  }
 }

 override fun onResume(activity:AppCompatActivity){
  super.onResume(activity)
  BinderBrokerBridge.probeExecutor.execute{BinderBrokerBridge.verifyActiveBroker(owner)}
  dispatchBrokerEvent("awai-broker-resume")
 }

 override fun onDestroy(activity:AppCompatActivity){
  BinderBrokerBridge.setDisconnectListener(null)
  attachedWebView=null
  super.onDestroy(activity)
 }

 private fun dispatchBrokerEvent(eventName:String){
  val wv=attachedWebView?:return
  wv.post{wv.evaluateJavascript("window.dispatchEvent(new CustomEvent('$eventName'))",null)}
 }

 @Command fun generateViaBroker(invoke:Invoke){
  startBrokerGenerate(invoke,invoke.getArgs())
 }

 @Command fun operation(invoke:Invoke){
  val args=invoke.getArgs();val action=args.optString("action")
  if(action=="status"){BinderBrokerBridge.probeExecutor.execute{try{invoke.resolve(JSObject(Models.status(owner).toString()))}catch(e:Exception){invoke.reject(ErrorCodes.of(e,"inference-unavailable"))}};return}
  // Read-only: the pinned catalog and this device's usage (AWAI-3203 stage 4a).
  if(action=="catalog"){invoke.resolve(JSObject(org.json.JSONObject(owner.assets.open("catalog.json").bufferedReader().use{it.readText()}).toString()));return}
  if(action=="usage"){invoke.resolve(JSObject(Models.usage(owner).toString()));return}
  // Downloads live in Murakumo Net; this app has no INTERNET permission. Open it explicitly.
  if(action=="open-net"){try{owner.startActivity(Intent().setComponent(android.content.ComponentName(Models.NET_PACKAGE,Models.NET_PACKAGE+".MainActivity")));invoke.resolve(JSObject().put("opened",true))}catch(e:Exception){invoke.reject("net-app-unavailable")};return}
  if(action=="cancel"){Engine.cancel();invoke.resolve(JSObject().put("cancelRequested",true));return}
  if(action=="generate-via-broker"||(action=="generate"&&args.optString("route")=="broker")){startBrokerGenerate(invoke,args);return}
  if(action=="release"&&args.optString("route")=="broker"){startBrokerUnload(invoke,args);return}
  if(action !in setOf("import","load","generate","release")){invoke.reject("unknown-operation");return}
  if(!Models.busy.compareAndSet(false,true)){invoke.reject("busy");return}
  if(action=="import"){
   val id=args.optString("model");try{Models.entry(owner,id)}catch(e:Exception){Models.busy.set(false);invoke.reject("unknown-model");return}
   if(Models.loadedId==id){Models.busy.set(false);invoke.reject("release-required");return}
   importing=id
   try{startActivityForResult(invoke,Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE),"importResult")}catch(e:Exception){Models.busy.set(false);invoke.reject("file-picker-unavailable")};return
  }
  if(action=="generate")Engine.prepare()
  Models.worker.execute{try{
   val result=when(action){
    "load"->{Models.load(owner,args.optString("model"));JSObject(Models.status(owner).toString())}
    "release"->{Models.release();JSObject(Models.status(owner).toString())}
    else->{
     val prompt=args.optString("prompt");val count=args.optInt("maxTokens",128);require(args.optString("modality","text")=="text"){"unsupported-modality"}
     JSObject().put("text",Models.generate(prompt,count)).put("outputTokens",Engine.tokens()).put("engine","llama.cpp").put("modality","text")
    }
   }
   invoke.resolve(result)
  }catch(e:Exception){invoke.reject(ErrorCodes.of(e,"inference-failed"))}finally{Models.busy.set(false)}}
 }

 private fun startBrokerGenerate(invoke:Invoke,args:JSObject){
  if(args.optString("modality","text")!="text"){invoke.reject("unsupported-modality");return}
  val prompt=args.optString("prompt")
  val count=args.optInt("maxTokens",128)
  if(prompt.isBlank()||prompt.toByteArray(Charsets.UTF_8).size>8192||count !in 1..256){invoke.reject("invalid-request");return}
  if(!Models.busy.compareAndSet(false,true)){invoke.reject("busy");return}
  val requestedModel=args.optString("model").trim()
  val consentToken=args.optString("consentToken").ifBlank{args.optString("consentId")}.trim()
  val vmSessionId=args.optString("vmSessionId").trim()
  if(consentToken.isNotBlank()){
   BinderBrokerBridge.inferenceExecutor.execute{try{
    val out=BinderBrokerBridge.generateViaBroker(owner,prompt,count,consentToken,requestedModel,vmSessionId)
    invoke.resolve(JSObject(out.toString()))
   }catch(e:Exception){invoke.reject(ErrorCodes.of(e,"inference-failed"))}finally{Models.busy.set(false)}}
   return
  }
  BinderBrokerBridge.probeExecutor.execute{
   try{
    val brokerStatus=BinderBrokerBridge.probeStatus(owner)
    if(!brokerStatus.optBoolean("available",false)){
     val code=if(brokerStatus.optString("reason")=="runtime-unavailable")"runtime-unavailable" else "broker-unavailable"
     Models.busy.set(false)
     invoke.reject(code)
     return@execute
    }
    val allowed=brokerStatus.optJSONArray("allowedModels")
    val targetModel=requestedModel.ifBlank{if(allowed!=null&&allowed.length()>0)allowed.optString(0,"").trim() else ""}
    if(targetModel.isBlank()){Models.busy.set(false);invoke.reject("model-not-allowed");return@execute}
    val consentIntent=BinderBrokerBridge.resolveConsentIntent(owner,targetModel)
    if(consentIntent==null){Models.busy.set(false);invoke.reject("broker-consent-required");return@execute}
    pendingBroker=PendingBrokerRequest(prompt,count,targetModel,BinderBrokerBridge.currentConnectionEpoch())
    owner.runOnUiThread{
     try{startActivityForResult(invoke,consentIntent,"brokerConsentResult")}
     catch(e:Exception){pendingBroker=null;Models.busy.set(false);invoke.reject("broker-unavailable")}
    }
   }catch(e:Exception){pendingBroker=null;Models.busy.set(false);invoke.reject(ErrorCodes.of(e,"broker-unavailable"))}
  }
 }

 @ActivityCallback fun brokerConsentResult(invoke:Invoke,result:ActivityResult){
  dispatchBrokerEvent("awai-broker-resume")
  val pending=pendingBroker
  pendingBroker=null
  if(pending==null){Models.busy.set(false);invoke.reject("invalid-request");return}
  if(BinderBrokerBridge.currentConnectionEpoch()!=pending.brokerEpoch){
   Models.busy.set(false)
   invoke.reject("broker-session-expired")
   return
  }
  if(result.resultCode!=Activity.RESULT_OK){
   val rawErr=result.data?.getStringExtra("error")?:""
   val code=when(rawErr){
    "UNAUTHORIZED_CALLER"->"caller-denied"
    "SESSION_EXPIRED"->"broker-session-expired"
    "MODEL_NOT_ALLOWED"->"model-not-allowed"
    "RUNTIME_UNAVAILABLE"->"runtime-unavailable"
    "INVALID_REQUEST"->"invalid-request"
    else->"broker-consent-required"
   }
   Models.busy.set(false)
   invoke.reject(code)
   return
  }
  val consentToken=result.data?.getStringExtra("consentId")?.trim()?:""
  val vmSessionId=result.data?.getStringExtra("vmSessionId")?.trim()?:""
  if(consentToken.isBlank()){Models.busy.set(false);invoke.reject("broker-consent-required");return}
  BinderBrokerBridge.inferenceExecutor.execute{try{
   val out=BinderBrokerBridge.generateViaBroker(owner,pending.prompt,pending.maxTokens,consentToken,pending.modelId,vmSessionId)
   invoke.resolve(JSObject(out.toString()))
  }catch(e:Exception){invoke.reject(ErrorCodes.of(e,"inference-failed"))}finally{Models.busy.set(false)}}
 }

 private fun startBrokerUnload(invoke:Invoke,args:JSObject){
  if(!Models.busy.compareAndSet(false,true)){invoke.reject("busy");return}
  Models.release()
  val requestedModel=args.optString("model").trim()
  val consentToken=args.optString("consentToken").ifBlank{args.optString("consentId")}.trim()
  val vmSessionId=args.optString("vmSessionId").trim()
  if(consentToken.isNotBlank()){
   BinderBrokerBridge.inferenceExecutor.execute{try{
    val brokerStatus=BinderBrokerBridge.probeStatus(owner)
    val loaded=brokerStatus.optJSONArray("loadedModels")
    val targetModel=requestedModel.ifBlank{if(loaded!=null&&loaded.length()>0)loaded.optString(0,"").trim() else ""}
    if(targetModel.isNotBlank()){
     val session=vmSessionId.ifBlank{brokerStatus.optString("activeSessionId","").trim()}
     BinderBrokerBridge.unloadModel(owner,targetModel,session,consentToken)
    }
    invoke.resolve(JSObject(Models.status(owner).toString()))
   }catch(e:Exception){invoke.reject(ErrorCodes.of(e,"broker-unavailable"))}finally{Models.busy.set(false)}}
   return
  }
  BinderBrokerBridge.probeExecutor.execute{
   try{
    val brokerStatus=BinderBrokerBridge.probeStatus(owner)
    val loaded=brokerStatus.optJSONArray("loadedModels")
    val targetModel=requestedModel.ifBlank{if(loaded!=null&&loaded.length()>0)loaded.optString(0,"").trim() else ""}
    if(!brokerStatus.optBoolean("available",false)||targetModel.isBlank()){
     Models.busy.set(false)
     invoke.resolve(JSObject(Models.status(owner).toString()))
     return@execute
    }
    val consentIntent=BinderBrokerBridge.resolveUnloadConsentIntent(owner,targetModel)
    if(consentIntent==null){Models.busy.set(false);invoke.reject("broker-consent-required");return@execute}
    pendingBrokerUnload=PendingBrokerUnload(targetModel,BinderBrokerBridge.currentConnectionEpoch())
    owner.runOnUiThread{
     try{startActivityForResult(invoke,consentIntent,"brokerUnloadConsentResult")}
     catch(e:Exception){pendingBrokerUnload=null;Models.busy.set(false);invoke.reject("broker-unavailable")}
    }
   }catch(e:Exception){pendingBrokerUnload=null;Models.busy.set(false);invoke.reject(ErrorCodes.of(e,"broker-unavailable"))}
  }
 }

 @ActivityCallback fun brokerUnloadConsentResult(invoke:Invoke,result:ActivityResult){
  dispatchBrokerEvent("awai-broker-resume")
  val pending=pendingBrokerUnload
  pendingBrokerUnload=null
  if(pending==null){Models.busy.set(false);invoke.reject("invalid-request");return}
  if(BinderBrokerBridge.currentConnectionEpoch()!=pending.brokerEpoch){
   Models.busy.set(false)
   invoke.reject("broker-session-expired")
   return
  }
  if(result.resultCode!=Activity.RESULT_OK){
   Models.busy.set(false)
   invoke.reject("broker-consent-required")
   return
  }
  val consentToken=result.data?.getStringExtra("consentId")?.trim()?:""
  val vmSessionId=result.data?.getStringExtra("vmSessionId")?.trim()?:""
  if(consentToken.isBlank()){Models.busy.set(false);invoke.reject("broker-consent-required");return}
  BinderBrokerBridge.inferenceExecutor.execute{try{
   BinderBrokerBridge.unloadModel(owner,pending.modelId,vmSessionId,consentToken)
   invoke.resolve(JSObject(Models.status(owner).toString()))
  }catch(e:Exception){invoke.reject(ErrorCodes.of(e,"broker-unavailable"))}finally{Models.busy.set(false)}}
 }

 @ActivityCallback fun importResult(invoke:Invoke,result:ActivityResult){
  if(result.resultCode!=Activity.RESULT_OK||result.data?.data==null){Models.busy.set(false);invoke.reject("cancelled");return}
  val uri=result.data!!.data!!;val id=importing?:run{Models.busy.set(false);invoke.reject("unknown-model");return}
  Models.worker.execute{try{Models.import(owner,uri,id);invoke.resolve(JSObject(Models.status(owner).toString()))}catch(e:Exception){invoke.reject("model-import-rejected")}finally{Models.busy.set(false)}}
 }
}
