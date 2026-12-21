package app.tauri.plugin
import android.app.Activity
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject
open class JSObject : JSONObject { constructor() : super(); constructor(s: String) : super(s)
  override fun put(name: String, value: Any?): JSObject { super.put(name, value); return this }
  override fun put(name: String, value: Boolean): JSObject { super.put(name, value); return this }
  override fun put(name: String, value: Int): JSObject { super.put(name, value); return this }
  override fun put(name: String, value: Long): JSObject { super.put(name, value); return this }
  override fun put(name: String, value: Double): JSObject { super.put(name, value); return this } }
class Invoke { fun getArgs(): JSObject = JSObject(); fun resolve(o: JSObject) {}; fun reject(m: String) {} }
open class Plugin(activity: Activity) {
  fun getPermissionState(alias: String): app.tauri.PermissionState = app.tauri.PermissionState.GRANTED
  fun requestPermissionForAlias(alias: String, invoke: Invoke, cb: String) {}
  open fun onPause(activity: AppCompatActivity) {}; open fun onDestroy(activity: AppCompatActivity) {} }
object PluginManager { var activity: Activity? = null }
