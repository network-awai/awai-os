package network.awai.speech

import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * AWAI-4477 (ADR-0016 Phase 2): listens in parallel with local TTS playback and stops the
 * track as soon as the person starts talking (barge-in).
 *
 * Capture runs on its own thread, not on the plugin's single speech worker, so the VAD sees
 * audio while playback writes. Only per-frame RMS values reach [VoiceActivityDetector]; no
 * samples are stored, logged or sent anywhere. Uses VOICE_COMMUNICATION with the platform
 * echo canceller and noise suppressor when the device offers them, and reports which were on.
 *
 * The caller must already hold RECORD_AUDIO and a confirmed physical input device.
 */
class BargeInMonitor(private val input: AudioDeviceInfo, private val stillActive: () -> Boolean) {
    private val running = AtomicBoolean(false)
    private val triggered = AtomicBoolean(false)
    private val onsetAtNs = AtomicLong(0)
    private val stoppedAtNs = AtomicLong(0)
    @Volatile private var track: AudioTrack? = null
    @Volatile var echoCanceller = false
        private set
    @Volatile var noiseSuppressor = false
        private set
    @Volatile var failed: String? = null
        private set
    private var thread: Thread? = null

    val bargedIn: Boolean get() = triggered.get()

    /** Milliseconds from VAD onset to the track being paused and flushed; null if no barge-in. */
    val stopMs: Double?
        get() {
            val a = onsetAtNs.get()
            val b = stoppedAtNs.get()
            return if (a == 0L || b == 0L) null else (b - a) / 1_000_000.0
        }

    fun start(playback: AudioTrack) {
        check(running.compareAndSet(false, true)) { "barge-in-already-running" }
        track = playback
        thread = Thread({ loop() }, "awai-speech-barge-in").also {
            it.priority = Thread.MAX_PRIORITY
            it.start()
        }
    }

    /** Stops playback now. Also used by tests and by an explicit UI interruption. */
    fun interrupt() {
        if (!triggered.compareAndSet(false, true)) return
        if (onsetAtNs.get() == 0L) onsetAtNs.set(System.nanoTime())
        val t = track
        try { t?.pause(); t?.flush() } catch (_: Exception) {}
        stoppedAtNs.set(System.nanoTime())
    }

    fun stop() {
        running.set(false)
        thread?.let { if (it !== Thread.currentThread()) it.join(500) }
        thread = null
        track = null
    }

    private fun loop() {
        val rate = 16000
        val minimum = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minimum <= 0) { failed = "barge-in-input-unavailable"; return }
        val rec = try {
            AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, maxOf(minimum, rate / 5 * 2))
        } catch (_: Exception) { failed = "barge-in-input-unavailable"; return }
        var aec: AcousticEchoCanceler? = null
        var ns: NoiseSuppressor? = null
        try {
            if (rec.state != AudioRecord.STATE_INITIALIZED || !rec.setPreferredDevice(input)) {
                failed = "barge-in-input-unavailable"; return
            }
            if (AcousticEchoCanceler.isAvailable()) {
                aec = AcousticEchoCanceler.create(rec.audioSessionId)
                val e = aec
                echoCanceller = e != null && e.setEnabled(true) == AcousticEchoCanceler.SUCCESS && e.enabled
            }
            if (NoiseSuppressor.isAvailable()) {
                ns = NoiseSuppressor.create(rec.audioSessionId)
                val s = ns
                noiseSuppressor = s != null && s.setEnabled(true) == NoiseSuppressor.SUCCESS && s.enabled
            }
            // Without an echo canceller the floor carries the assistant's own voice; demand more.
            val vad = VoiceActivityDetector(floorMultiplier = if (echoCanceller) 3.0 else 4.5)
            val frame = ShortArray(rate / 50)
            rec.startRecording()
            while (running.get() && !triggered.get() && stillActive()) {
                val n = rec.read(frame, 0, frame.size, AudioRecord.READ_BLOCKING)
                if (n < 0) { failed = "barge-in-input-failed"; break }
                if (n == 0) continue
                if (rec.routedDevice?.id != input.id) { failed = "microphone-route-unconfirmed"; break }
                if (vad.accept(VoiceActivityDetector.rms(frame, n)) == VoiceActivityDetector.Event.ONSET) {
                    onsetAtNs.set(System.nanoTime())
                    interrupt()
                }
            }
        } catch (_: Exception) {
            failed = "barge-in-input-failed"
        } finally {
            try { rec.stop() } catch (_: Exception) {}
            rec.release()
            try { aec?.release() } catch (_: Exception) {}
            try { ns?.release() } catch (_: Exception) {}
        }
    }
}
