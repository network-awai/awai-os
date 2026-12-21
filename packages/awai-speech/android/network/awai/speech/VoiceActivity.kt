package network.awai.speech

/**
 * AWAI-4477 (ADR-0016 Phase 2): frame-level voice activity detector for barge-in.
 *
 * Pure logic with no Android imports. It sees one RMS value per 20 ms frame and never holds
 * audio samples, so nothing it keeps can reconstruct speech.
 *
 * The first [calibrationFrames] frames set an adaptive noise floor. While the assistant is
 * speaking, that floor includes residual echo, so the onset threshold is a multiple of the
 * floor and an absolute minimum. [onsetFrames] consecutive loud frames are needed for an
 * onset; a single click or a TTS transient does not interrupt playback.
 */
class VoiceActivityDetector(
    private val calibrationFrames: Int = 10,
    private val onsetFrames: Int = 3,
    private val releaseFrames: Int = 15,
    private val minimumRms: Double = 0.008,
    private val floorMultiplier: Double = 3.0,
) {
    enum class Event { NONE, ONSET, OFFSET }

    init {
        require(calibrationFrames in 1..200 && onsetFrames in 1..50 && releaseFrames in 1..500)
        require(minimumRms > 0 && floorMultiplier >= 1.0)
    }

    private var frames = 0
    private var floor = 0.0
    private var loud = 0
    private var quiet = 0
    var speaking = false
        private set

    val threshold: Double get() = maxOf(minimumRms, floor * floorMultiplier)

    fun accept(rms: Double): Event {
        val v = if (rms.isFinite() && rms >= 0) minOf(rms, 1.0) else 0.0
        frames++
        if (frames <= calibrationFrames) {
            floor = maxOf(floor, v)
            return Event.NONE
        }
        if (!speaking) {
            // Slowly follow a quieter room; never raise the floor from loud frames.
            if (v < threshold) floor = floor * 0.95 + v * 0.05
            loud = if (v >= threshold) loud + 1 else 0
            if (loud >= onsetFrames) {
                speaking = true
                loud = 0
                quiet = 0
                return Event.ONSET
            }
            return Event.NONE
        }
        quiet = if (v < threshold) quiet + 1 else 0
        if (quiet >= releaseFrames) {
            speaking = false
            quiet = 0
            return Event.OFFSET
        }
        return Event.NONE
    }

    companion object {
        /** RMS of 16-bit PCM in [-1, 1]. */
        fun rms(frame: ShortArray, count: Int): Double {
            if (count <= 0) return 0.0
            var sum = 0.0
            for (i in 0 until minOf(count, frame.size)) {
                val s = frame[i] / 32768.0
                sum += s * s
            }
            return kotlin.math.sqrt(sum / count)
        }
    }
}
