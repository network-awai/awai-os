package network.itonami.app
import android.content.Context
import android.content.Intent
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.plugin.JSObject
open class MainActivity : AppCompatActivity() { fun requestScreenCapture(i: Intent, cb: (ActivityResult) -> Unit) {} }
object ScreenRecordingService { fun result() = JSObject(); fun requestStop() = true; fun isBusy() = false; fun reserve() = true
  fun startIntent(c: Context, d: Intent) = d; fun failStart() {} }
