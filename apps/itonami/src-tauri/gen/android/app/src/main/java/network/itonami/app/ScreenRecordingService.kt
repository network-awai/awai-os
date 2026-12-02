package network.itonami.app

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.MediaStore
import android.view.WindowManager
import app.tauri.plugin.JSObject
import java.io.File
import java.util.UUID

class ScreenRecordingService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var recording: MediaRecorder? = null
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var temporary: File? = null
    private var pendingMovie: Uri? = null
    private var copyWorker: Thread? = null
    private var recordingStarted = false
    private var finishing = false
    private val timeout = Runnable { finishRecording() }
    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() = finishRecording()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            if (active === this && state == "recording") finishRecording()
            else if (active !== this) stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action != START || state != "starting" ||
            intent.getStringExtra(RESERVATION) != reservation) {
            if (!isBusy()) stopSelf()
            return START_NOT_STICKY
        }
        reservation = null
        active = this
        try {
            startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
            val grant = requireNotNull(intent.getParcelableExtra(GRANT, Intent::class.java))
            val manager = getSystemService(MediaProjectionManager::class.java)
            val source = requireNotNull(manager.getMediaProjection(Activity.RESULT_OK, grant))
            projection = source
            source.registerCallback(projectionCallback, main)

            val bounds = getSystemService(WindowManager::class.java).maximumWindowMetrics.bounds
            val scale = minOf(1.0, 1920.0 / maxOf(bounds.width(), bounds.height()))
            val width = ((bounds.width() * scale).toInt() / 2 * 2).coerceAtLeast(2)
            val height = ((bounds.height() * scale).toInt() / 2 * 2).coerceAtLeast(2)
            val density = resources.displayMetrics.densityDpi
            val output = File.createTempFile("screen-", ".mp4", cacheDir)
            temporary = output
            val encoder = MediaRecorder(this)
            recording = encoder
            encoder.setVideoSource(MediaRecorder.VideoSource.SURFACE)
            encoder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            encoder.setOutputFile(output.absolutePath)
            encoder.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
            encoder.setVideoSize(width, height)
            encoder.setVideoFrameRate(30)
            encoder.setVideoEncodingBitRate(4_000_000)
            encoder.setMaxDuration(MAX_DURATION_MS)
            encoder.setMaxFileSize(MAX_BYTES)
            encoder.setOnInfoListener { _, code, _ ->
                if (code == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED ||
                    code == MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED) finishRecording()
            }
            encoder.setOnErrorListener { _, _, _ -> finishRecording(save = false) }
            encoder.prepare()
            display = requireNotNull(source.createVirtualDisplay(
                "Itonami", width, height, density, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                encoder.surface, null, main
            ))
            encoder.start()
            recordingStarted = true
            state = "recording"
            main.postDelayed(timeout, MAX_DURATION_MS.toLong())
        } catch (_: Exception) {
            finishRecording(save = false)
        }
        return START_NOT_STICKY
    }

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(
            CHANNEL, getString(R.string.screen_recording), NotificationManager.IMPORTANCE_LOW
        ))
        val stop = PendingIntent.getService(this, 0, Intent(this, javaClass).setAction(STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle(getString(R.string.screen_recording))
            .setContentText(getString(R.string.screen_recording_detail))
            .setOngoing(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .addAction(Notification.Action.Builder(null, getString(R.string.screen_stop), stop).build())
            .build()
    }

    private fun finishRecording(save: Boolean = true, failureState: String = "failed") {
        if (active !== this || finishing) return
        finishing = true
        main.removeCallbacks(timeout)
        if (!save) releaseDisplay()
        val stopped = save && recordingStarted && runCatching { requireNotNull(recording).stop() }.isSuccess
        releaseDisplay()
        runCatching { recording?.release() }
        recording = null
        projection?.let {
            runCatching { it.unregisterCallback(projectionCallback) }
            runCatching { it.stop() }
        }
        projection = null
        val file = temporary
        if (stopped && file != null && file.length() in 1..MAX_BYTES) {
            val uri = runCatching { insertPendingMovie() }.getOrNull()
            if (uri != null) {
                pendingMovie = uri
                state = "saving"
                val size = file.length()
                copyWorker = Thread({
                    val copied = runCatching {
                        requireNotNull(contentResolver.openOutputStream(uri, "w")).use { out ->
                            file.inputStream().use { input ->
                                var written = 0L
                                val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                                while (!Thread.currentThread().isInterrupted) {
                                    val count = input.read(buffer)
                                    if (count < 0) break
                                    out.write(buffer, 0, count)
                                    written += count
                                }
                                written
                            }
                        } == size
                    }.getOrDefault(false)
                    main.post { finishSaving(uri, copied) }
                }, "itonami-screen-save").also { it.start() }
                return
            }
        }
        complete(failureState)
    }

    private fun releaseDisplay() {
        runCatching { display?.release() }
        display = null
    }

    private fun insertPendingMovie(): Uri? {
        val values = ContentValues().apply {
            put(MediaStore.Video.Media.DISPLAY_NAME, "Itonami-${UUID.randomUUID()}.mp4")
            put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
            put(MediaStore.Video.Media.RELATIVE_PATH, "Movies/Awai")
            put(MediaStore.Video.Media.IS_PENDING, 1)
        }
        return contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
    }

    // Publication and sensitive entry are serialized on the main thread.
    private fun finishSaving(uri: Uri, copied: Boolean) {
        if (active !== this || pendingMovie != uri) return
        val published = copied && runCatching {
            val values = ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) }
            contentResolver.update(uri, values, null, null) == 1
        }.getOrDefault(false)
        if (published) pendingMovie = null
        complete(if (published) "saved" else "failed")
    }

    private fun discardRecording(terminal: String = "failed") {
        if (finishing) complete(terminal)
        else finishRecording(save = false, failureState = terminal)
    }

    private fun complete(terminal: String) {
        copyWorker?.interrupt()
        copyWorker = null
        pendingMovie?.let { runCatching { contentResolver.delete(it, null, null) } }
        pendingMovie = null
        temporary?.delete()
        temporary = null
        state = terminal
        active = null
        retiring = this
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        finishRecording()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        if (active === this) discardRecording()
        if (retiring === this) retiring = null
        super.onDestroy()
    }

    companion object {
        private const val START = "network.itonami.app.screen.START"
        private const val STOP = "network.itonami.app.screen.STOP"
        private const val RESERVATION = "capture-reservation"
        private const val GRANT = "projection-grant"
        private const val STOPPED_SENSITIVE = "stopped-sensitive-surface"
        private const val CHANNEL = "itonami-screen-recording"
        private const val NOTIFICATION_ID = 3499
        private const val MAX_DURATION_MS = 300_000
        private const val MAX_BYTES = 180_000_000L

        // Plugin, lifecycle, notification and projection callbacks use the Android main thread.
        private var active: ScreenRecordingService? = null
        private var retiring: ScreenRecordingService? = null
        private var state = "idle"
        private var reservation: String? = null

        fun isBusy() = state in setOf("starting", "recording", "saving")

        fun reserve(): String? {
            if (isBusy() || retiring != null) return null
            return UUID.randomUUID().toString().also {
                reservation = it
                state = "starting"
            }
        }

        fun failStart(token: String) {
            if (reservation != token) return
            reservation = null
            state = "failed"
        }

        fun discardForSensitiveSurface() {
            if (reservation != null) {
                reservation = null
                state = STOPPED_SENSITIVE
            }
            active?.discardRecording(STOPPED_SENSITIVE)
        }

        fun requestStop(): Boolean {
            val service = active ?: return false
            if (state != "recording") return false
            service.finishRecording()
            return true
        }

        fun result() = JSObject().put("schema", "awai.screen-tools.result.v1").put("state", state)

        fun startIntent(context: Context, grant: Intent, reservation: String) =
            Intent(context, ScreenRecordingService::class.java).setAction(START)
                .putExtra(GRANT, grant).putExtra(RESERVATION, reservation)
    }
}
