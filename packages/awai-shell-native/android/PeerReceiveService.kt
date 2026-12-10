package network.awai.shell

import android.app.*
import android.content.*
import android.content.pm.ApplicationInfo
import android.content.pm.ServiceInfo
import android.os.*
import java.io.File
import java.io.FileOutputStream
import org.json.JSONObject

/** Visible bounded receive carrier. Never restarts itself or acquires new grants. */
class PeerReceiveService: Service() {
    companion object { @Volatile var activeId:String?=null; const val STOP="network.awai.shell.STOP_RECEIVE" }
    private var sessionId:String?=null
    private val handler=Handler(Looper.getMainLooper())
    private var observationReceiver:BroadcastReceiver?=null
    // Debug-only, bounded local metadata. No timer, wake lock, payload or key.
    private fun observe(event:String,battery:Intent?=null) {
        if(applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE==0)return
        try {
            val power=getSystemService(PowerManager::class.java)
            val status=battery?:registerReceiver(null,IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val record=JSONObject().put("schema","awai.receive.power.observation.v1")
                .put("event",event).put("wallMs",System.currentTimeMillis())
                .put("elapsedMs",SystemClock.elapsedRealtime())
                .put("idle",power.isDeviceIdleMode).put("interactive",power.isInteractive)
                .put("powerSave",power.isPowerSaveMode)
                .put("exempt",power.isIgnoringBatteryOptimizations(packageName))
                .put("plugged",status?.getIntExtra(BatteryManager.EXTRA_PLUGGED,-1)?:-1)
            if(Build.VERSION.SDK_INT>=33)record.put("lightIdle",power.isDeviceLightIdleMode)
            val bytes=(record.toString()+"\n").toByteArray(Charsets.UTF_8)
            val file=File(filesDir,"awai-receive-observations-v1.jsonl")
            // Preserve existing observations when full rather than rotating evidence.
            if(file.length()+bytes.size<=131072)FileOutputStream(file,true).use {it.write(bytes);it.fd.sync()}
        }catch(_:Exception){/* Diagnostic failure never widens or restarts a grant. */}
    }
    private fun beginObservations() {
        if(applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE==0||observationReceiver!=null)return
        try {
            val receiver=object:BroadcastReceiver(){override fun onReceive(context:Context,intent:Intent){
                val event=when(intent.action){Intent.ACTION_BATTERY_CHANGED->"battery";PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED->"idle";PowerManager.ACTION_DEVICE_LIGHT_IDLE_MODE_CHANGED->"light-idle";else->return}
                observe(event,if(intent.action==Intent.ACTION_BATTERY_CHANGED)intent else null)
            }}
            val filter=IntentFilter().apply {addAction(Intent.ACTION_BATTERY_CHANGED);addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED);if(Build.VERSION.SDK_INT>=33)addAction(PowerManager.ACTION_DEVICE_LIGHT_IDLE_MODE_CHANGED)}
            observationReceiver=receiver
            if(Build.VERSION.SDK_INT>=33)registerReceiver(receiver,filter,Context.RECEIVER_NOT_EXPORTED)else registerReceiver(receiver,filter)
            observe("started")
        }catch(_:Exception){/* Receiving remains governed by the existing bounded grant. */}
    }
    override fun onBind(intent:Intent?)=null
    private fun text(name:String):String=getString(resources.getIdentifier(name,"string",packageName))
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int {
        val id=intent?.getStringExtra("sessionId")
        if(intent?.action==STOP) {if(id==sessionId)stopSelf();return START_NOT_STICKY}
        val until=intent?.getLongExtra("until",0)?:0
        if(id==null || !PeerRuntime.active(id) || until<=System.currentTimeMillis()/1000 || until>System.currentTimeMillis()/1000+21600){stopSelf();return START_NOT_STICKY}
        if(sessionId!=null && sessionId!=id){PeerRuntime.cancel(id);return START_NOT_STICKY}
        sessionId=id
        try {
            val manager=getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel("awai-peer-receive",text("awai_peer_receive_channel"),NotificationManager.IMPORTANCE_LOW))
            val stop=PendingIntent.getService(this,1,Intent(this,PeerReceiveService::class.java).setAction(STOP).putExtra("sessionId",id),PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val launch=packageManager.getLaunchIntentForPackage(packageName)
            val builder=Notification.Builder(this,"awai-peer-receive")
                .setSmallIcon(android.R.drawable.stat_sys_upload_done)
                .setContentTitle(applicationInfo.loadLabel(packageManager).toString()+" · "+text("awai_peer_receiving"))
                .setContentText(text("awai_peer_receive_description"))
                .setOngoing(true).addAction(Notification.Action.Builder(null,text("awai_peer_stop"),stop).build())
            if(launch!=null)builder.setContentIntent(PendingIntent.getActivity(this,2,launch,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            if(Build.VERSION.SDK_INT>=29)startForeground(3001,builder.build(),ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) else startForeground(3001,builder.build())
            activeId=id
            beginObservations()
            handler.removeCallbacksAndMessages(null)
            handler.postDelayed({stopSelf()},(until*1000-System.currentTimeMillis()).coerceAtLeast(1))
        } catch(e:Exception){PeerRuntime.cancel(id);stopSelf()}
        return START_NOT_STICKY
    }
    override fun onTimeout(startId:Int,fgsType:Int){sessionId?.let{PeerRuntime.cancel(it)};stopSelf()}
    override fun onDestroy(){observe("stopped");observationReceiver?.let{try{unregisterReceiver(it)}catch(_:Exception){}};observationReceiver=null;handler.removeCallbacksAndMessages(null);sessionId?.let{PeerRuntime.cancel(it)};if(activeId==sessionId)activeId=null;stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy()}
}
