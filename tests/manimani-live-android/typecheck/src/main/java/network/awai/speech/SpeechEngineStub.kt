package network.awai.speech
import android.content.Context
import com.k2fsa.sherpa.onnx.GeneratedAudio
internal class SpeechEngine(private val context: Context) { fun verify() {}; fun recognize(s: FloatArray, r: Int) = ""
  fun synthesize(t: String) = GeneratedAudio(FloatArray(1), 44100); fun close() {}
  companion object { fun resample16k(s: FloatArray, r: Int) = s } }
