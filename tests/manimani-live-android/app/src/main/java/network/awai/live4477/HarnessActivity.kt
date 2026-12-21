package network.awai.live4477

import android.app.Activity
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.util.Log
import android.view.WindowManager
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import network.awai.speech.BargeInMonitor
import network.itonami.app.ScreenNavigationService
import java.io.File

/**
 * AWAI-4477 Cuttlefish harness. Commands (adb shell am start ... --es cmd X):
 *  hierarchy  one ScreenNavigationService snapshot -> files/hierarchy.json + logcat
 *  bargein    3 s TTS-like tone with BargeInMonitor; forced interrupt at 1 s -> files/bargein.json
 *  echo       same tone, no forced interrupt: did the VAD trigger on our own playback?
 * Screens: HarnessActivity shows plain text + a password field; SecureActivity sets FLAG_SECURE.
 */
open class HarnessActivity : Activity() {
    protected open val secure = false
    private val main = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (secure) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48, 48, 48, 48) }
        col.addView(TextView(this).apply { text = if (secure) "SECURE-SECRET-4477 balance 9,876,543" else "PUBLIC-LABEL-4477 hello"; textSize = 28f })
        col.addView(EditText(this).apply { inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD; setText("PASSWORD-4477-hunter2") })
        col.addView(EditText(this).apply { setText("TYPED-4477-draft") })
        setContentView(col)
    }

    override fun onResume() {
        super.onResume()
        val cmd = intent.getStringExtra("cmd") ?: return
        intent.removeExtra("cmd")
        main.postDelayed({ run(cmd) }, 1500)
    }

    private fun write(name: String, body: String) {
        File(filesDir, name).writeText(body)
        Log.i("Awai4477", "$name $body")
    }

    private fun run(cmd: String) {
        when (cmd) {
            "hierarchy" -> ScreenNavigationService.hierarchy { s ->
                write("hierarchy.json", s?.toString(2) ?: "{\"error\":\"screen-navigation-unavailable\"}")
            }
            "bargein", "echo" -> Thread { bargeIn(cmd == "bargein") }.start()
        }
    }

    private fun bargeIn(forced: Boolean) {
        val rate = 44100
        val samples = FloatArray(rate * 3) { i -> (0.4 * Math.sin(2 * Math.PI * 220 * i / rate) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * i / rate))).toFloat() }
        val input = getSystemService(AudioManager::class.java).getDevices(AudioManager.GET_DEVICES_INPUTS).firstOrNull()
        if (input == null) { write("${forcedName(forced)}.json", "{\"error\":\"no-input-device\"}"); return }
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(maxOf(AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT), rate / 5 * 4))
            .setTransferMode(AudioTrack.MODE_STREAM).build()
        val monitor = BargeInMonitor(input) { true }
        val t0 = System.nanoTime()
        track.play()
        monitor.start(track)
        if (forced) main.postDelayed({ monitor.interrupt() }, 1000)
        var at = 0
        while (at < samples.size && !monitor.bargedIn) {
            val n = minOf(2048, samples.size - at)
            val w = track.write(samples, at, n, AudioTrack.WRITE_NON_BLOCKING)
            if (w <= 0) { Thread.sleep(5); continue }
            at += w
        }
        while (!monitor.bargedIn && track.playbackHeadPosition < samples.size && System.nanoTime() - t0 < 5_000_000_000) Thread.sleep(10)
        val head = track.playbackHeadPosition
        val stateAfter = track.playState
        monitor.stop(); track.stop(); track.release()
        write("${forcedName(forced)}.json", "{\"forced\":$forced,\"bargeIn\":${monitor.bargedIn},\"bargeInStopMs\":${monitor.stopMs},\"echoCanceller\":${monitor.echoCanceller},\"noiseSuppressor\":${monitor.noiseSuppressor},\"monitorFailure\":${monitor.failed?.let { "\"$it\"" }},\"inputType\":${input.type},\"playedFrames\":$head,\"totalFrames\":${samples.size},\"playStateAfter\":$stateAfter,\"elapsedMs\":${(System.nanoTime() - t0) / 1_000_000}}")
    }

    private fun forcedName(forced: Boolean) = if (forced) "bargein" else "echo"
}

class SecureActivity : HarnessActivity() { override val secure = true }
