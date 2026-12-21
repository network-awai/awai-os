package network.awai.speech

import network.awai.speech.VoiceActivityDetector.Event
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceActivityDetectorTest {
    private fun feed(v: VoiceActivityDetector, rms: Double, frames: Int) = (0 until frames).map { v.accept(rms) }

    @Test fun onsetNeedsConsecutiveLoudFramesAfterCalibration() {
        val v = VoiceActivityDetector()
        assertTrue(feed(v, 0.01, 10).all { it == Event.NONE }) // calibration: floor = 0.01 (echo)
        assertEquals(listOf(Event.NONE, Event.NONE), feed(v, 0.05, 2))
        assertEquals(Event.ONSET, v.accept(0.05))
        assertTrue(v.speaking)
    }

    @Test fun echoAtCalibrationLevelDoesNotTrigger() {
        val v = VoiceActivityDetector()
        feed(v, 0.02, 10)
        assertTrue(feed(v, 0.025, 500).none { it == Event.ONSET })
    }

    @Test fun singleClickDoesNotTrigger() {
        val v = VoiceActivityDetector()
        feed(v, 0.001, 10)
        val events = (0 until 100).map { v.accept(if (it % 10 == 0) 0.5 else 0.001) }
        assertTrue(events.none { it == Event.ONSET })
    }

    @Test fun offsetAfterReleaseFrames() {
        val v = VoiceActivityDetector()
        feed(v, 0.001, 10); feed(v, 0.2, 3)
        val e = feed(v, 0.0, 15)
        assertEquals(Event.OFFSET, e.last())
        assertTrue(e.dropLast(1).all { it == Event.NONE })
    }

    @Test fun invalidValuesAreSilence() {
        val v = VoiceActivityDetector()
        feed(v, 0.001, 10)
        assertTrue(feed(v, Double.NaN, 50).none { it == Event.ONSET })
        assertTrue(feed(v, -1.0, 50).none { it == Event.ONSET })
    }

    @Test fun rmsOfPcm() {
        assertEquals(0.0, VoiceActivityDetector.rms(ShortArray(320), 320), 1e-9)
        assertEquals(0.5, VoiceActivityDetector.rms(ShortArray(320) { 16384 }, 320), 1e-6)
        assertEquals(0.0, VoiceActivityDetector.rms(ShortArray(0), 0), 1e-9)
    }
}
