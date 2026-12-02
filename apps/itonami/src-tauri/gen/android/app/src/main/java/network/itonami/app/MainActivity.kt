package network.itonami.app
import android.os.Bundle
import android.content.Intent
import androidx.activity.result.ActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.max
import android.content.res.Configuration
import network.awai.systembars.SystemBars
class MainActivity : TauriActivity() {
 internal var captureWebView: WebView? = null
  private set

 override fun onWebViewCreate(webView: WebView) {
  super.onWebViewCreate(webView)
  captureWebView = webView
 }

 internal var captureDocument: String? = null
  private set

 internal fun setCaptureDocument(documentId: String, webView: WebView) {
  if (captureDocument == documentId) return
  captureDocument = documentId
  val previousSurfaces = sensitiveSurfaces.toSet()
  if (previousSurfaces.isNotEmpty()) {
   afterWebViewFrame(webView) {
    if (sensitiveSurfaces.removeAll(previousSurfaces) && sensitiveSurfaces.isEmpty()) {
     window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
   }
  }
 }

 private val sensitiveSurfaces = mutableSetOf<String>()
 internal val isSensitiveSurfaceActive get() = sensitiveSurfaces.isNotEmpty()

 internal fun enterSensitiveSurface(token: String, ready: () -> Unit) {
  if (sensitiveSurfaces.add(token) && sensitiveSurfaces.size == 1) {
   window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
   screenCaptureInvalidated = true
   ScreenRecordingService.discardForSensitiveSurface()
  }
  // Wait for the window relayout and a committed frame before allowing the WebView to render.
  afterFrame(window.decorView, ready)
 }

 internal fun leaveSensitiveSurface(token: String, webView: WebView, released: () -> Unit) {
  if (token !in sensitiveSurfaces) {
   released()
   return
  }
  // React has already removed the view. Keep the flag through the frame reflecting that removal.
  afterWebViewFrame(webView) {
   if (sensitiveSurfaces.remove(token) && sensitiveSurfaces.isEmpty()) {
    window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
   }
   released()
  }
 }

 private fun afterWebViewFrame(webView: WebView, done: () -> Unit) {
  webView.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
   override fun onComplete(requestId: Long) = afterFrame(webView, done)
  })
 }

 private fun afterFrame(view: View, done: () -> Unit) {
  view.viewTreeObserver.registerFrameCommitCallback {
   view.post { if (!isDestroyed && !isFinishing) done() }
  }
  view.invalidate()
 }

 private var screenCaptureInvalidated = false
 private var screenCaptureResult: ((ActivityResult) -> Unit)? = null
 private val screenCapture = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
  val callback = screenCaptureResult
  screenCaptureResult = null
  callback?.invoke(if (screenCaptureInvalidated) ActivityResult(android.app.Activity.RESULT_CANCELED, null) else result)
 }

 internal fun requestScreenCapture(intent: Intent, onResult: (ActivityResult) -> Unit) {
  check(screenCaptureResult == null && !isSensitiveSurfaceActive)
  screenCaptureInvalidated = false
  screenCaptureResult = onResult
  try {
   screenCapture.launch(intent)
  } catch (error: Exception) {
   screenCaptureResult = null
   throw error
  }
 }

 override fun onDestroy() {
  val callback = screenCaptureResult
  screenCaptureResult = null
  callback?.invoke(ActivityResult(android.app.Activity.RESULT_CANCELED, null))
  super.onDestroy()
 }

 override fun onRequestPermissionsResult(requestCode:Int,permissions:Array<out String>,grantResults:IntArray){
  super.onRequestPermissionsResult(requestCode,permissions,grantResults)
  if(requestCode==3104 && grantResults.size==1 && grantResults[0]==android.content.pm.PackageManager.PERMISSION_GRANTED)AgentTransport.configure(this)
 }
 override fun onCreate(savedInstanceState:Bundle?) {
  enableEdgeToEdge();super.onCreate(savedInstanceState)
  AgentTransport.configure(this)
  val content=findViewById<View>(android.R.id.content)
  ViewCompat.setOnApplyWindowInsetsListener(content){view,insets->
   val bars=insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
   val ime=insets.getInsets(WindowInsetsCompat.Type.ime())
   view.setPadding(bars.left,bars.top,bars.right,max(bars.bottom,ime.bottom));insets
  }
  ViewCompat.requestApplyInsets(content)
  SystemBars.applyForUiMode(this, resources.configuration)
 }
 // uiMode is in the manifest's configChanges, so a theme switch arrives
 // here instead of recreating the activity.
 override fun onConfigurationChanged(newConfig: Configuration) {
  super.onConfigurationChanged(newConfig)
  SystemBars.applyForUiMode(this, newConfig)
 }
}
