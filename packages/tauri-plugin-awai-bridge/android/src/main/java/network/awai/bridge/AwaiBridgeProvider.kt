package network.awai.bridge

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import org.json.JSONObject

/**
 * Shared standard-app device bridge (AWAI-4599, Bot item 1443).
 *
 * Authority is the app id plus .bridge. query() returns the full journal
 * envelope plus revision; call(write) performs an expectedRevision CAS.
 * Guarded twice: signature-level manifest permissions BRIDGE_READ and
 * BRIDGE_WRITE, plus an explicit checkSignatures(callingUid, myUid) ==
 * SIGNATURE_MATCH check in every entry point. Any mismatch, a shell
 * caller (uid below 10000), or unreadable on-disk state throws
 * SecurityException. Malformed JSON is preserved byte-for-byte and writes
 * are refused, matching app-yotei#30. No paths, URLs, commands or egress.
 * Holds no secrets (ADR-0093).
 *
 * State file: Tauri on Android resolves app_local_data_dir() to
 * ctx.filesDir, so Rust (BridgeStore in app_local_data_dir) and this
 * provider (File(ctx.filesDir, "awai-bridge-state.json")) share exactly
 * one file. The Rust store serializes its own writes with a Mutex and the
 * provider serializes with STATE_LOCK; cross-language write contention is
 * still bounded by the revision CAS, and a losing writer sees
 * state-conflict instead of overwriting.
 */
class AwaiBridgeProvider : ContentProvider() {

    override fun onCreate(): Boolean = true

    private fun requireSameSigner(callerUid: Int) {
        val ctx: Context = context ?: throw SecurityException("bridge-context-unavailable")
        if (callerUid < 10000) throw SecurityException("bridge-caller-not-an-app")
        val myUid = android.os.Process.myUid()
        if (ctx.packageManager.checkSignatures(callerUid, myUid) != PackageManager.SIGNATURE_MATCH) {
            throw SecurityException("bridge-signer-mismatch")
        }
    }

    private fun stateFile(): File {
        val ctx = context ?: throw SecurityException("bridge-context-unavailable")
        // Tauri app_local_data_dir() == ctx.filesDir on Android. Keep this
        // in lockstep with store.rs STATE_FILE in the same directory.
        return File(ctx.filesDir, "awai-bridge-state.json").canonicalFile
    }

    private fun readEnvelope(): JSONObject {
        val file = stateFile()
        if (!file.exists()) {
            return JSONObject().put("schema", "awai.shell.host.v1").put("revision", 0)
        }
        val raw = file.readText(Charsets.UTF_8)
        if (raw.toByteArray(Charsets.UTF_8).size > MAX_BYTES) {
            throw SecurityException("bridge-state-too-large")
        }
        val parsed = try { JSONObject(raw) } catch (e: Exception) {
            throw SecurityException("bridge-state-unreadable")
        }
        // Revision must be a strictly positive JSON integer, not a string
        // or a fractional number that optLong would silently coerce.
        val revisionValue = parsed.opt("revision")
        val revisionOk = revisionValue is Number &&
            revisionValue.toDouble() == revisionValue.toLong().toDouble() &&
            revisionValue.toLong() > 0
        if (parsed.optString("schema") != "awai.shell.host.v1" ||
            !parsed.has("revision") || !parsed.has("data") || !revisionOk
        ) { throw SecurityException("bridge-state-unreadable") }
        return parsed
    }

    override fun query(
        uri: Uri,
        projection: Array<String>?,
        selection: String?,
        selectionArgs: Array<String>?,
        sortOrder: String?,
    ): Cursor {
        requireSameSigner(Binder.getCallingUid())
        if (uri.path != "/journal" || uri.query != null ||
            selection != null || selectionArgs != null || sortOrder != null
        ) { throw IllegalArgumentException("unsupported-uri") }
        val journal = synchronized(STATE_LOCK) { readEnvelope() }
        val cursor = MatrixCursor(arrayOf("journal", "revision"))
        val data = if (journal.has("data")) journal.opt("data") else JSONObject.NULL
        val envelope = JSONObject()
            .put("schema", journal.optString("schema"))
            .put("revision", journal.optLong("revision", 0))
            .put("data", data)
            .toString()
        cursor.addRow(arrayOf<Any>(envelope, journal.optLong("revision", 0)))
        return cursor
    }

    override fun getType(uri: Uri): String =
        "vnd.android.cursor.item/vnd.network.awai.bridge"

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
        requireSameSigner(Binder.getCallingUid())
        return when (method) {
            "read" -> {
                val journal = synchronized(STATE_LOCK) { readEnvelope() }
                Bundle().apply {
                    putString("schema", journal.optString("schema"))
                    putLong("revision", journal.optLong("revision", 0))
                    putString("dataJson", journal.opt("data")?.toString() ?: "null")
                    putString("journal", journal.toString())
                }
            }
            "write" -> {
                val expected = extras?.getLong("expectedRevision", -1L) ?: -1L
                val dataJson = extras?.getString("dataJson")
                    ?: throw SecurityException("bridge-write-payload-invalid")
                if (expected < 0 || expected >= Long.MAX_VALUE) {
                    throw SecurityException("bridge-write-revision-invalid")
                }
                if (dataJson.toByteArray(Charsets.UTF_8).size > MAX_BYTES) {
                    throw SecurityException("bridge-write-too-large")
                }
                val dataValue = try { JSONObject(dataJson) } catch (e: Exception) {
                    try { org.json.JSONArray(dataJson) } catch (e2: Exception) {
                        throw SecurityException("bridge-write-payload-invalid")
                    }
                }
                // Binder threads can race: the revision check and the atomic
                // write must be one synchronized unit so two writers cannot
                // both pass expectedRevision and overwrite each other.
                synchronized(STATE_LOCK) {
                    val currentRevision = readEnvelope().optLong("revision", 0)
                    if (currentRevision != expected) {
                        throw SecurityException("bridge-state-conflict")
                    }
                    val next = JSONObject()
                        .put("schema", "awai.shell.host.v1")
                        .put("revision", expected + 1)
                        .put("data", dataValue)
                    val raw = next.toString()
                    if (raw.toByteArray(Charsets.UTF_8).size > MAX_BYTES) {
                        throw SecurityException("bridge-write-too-large")
                    }
                    writeAtomically(raw)
                    Bundle().apply {
                        putString("schema", "awai.shell.host.v1")
                        putLong("revision", expected + 1)
                        putString("journal", raw)
                    }
                }
            }
            else -> throw IllegalArgumentException("unsupported-method")
        }
    }

    private fun writeAtomically(raw: String) {
        val target = stateFile()
        val tmp = File(target.parentFile, "awai-bridge-state.json.tmp")
        target.parentFile?.mkdirs()
        // Write + flush + fsync the temp FILE, close, then rename. A previous
        // directory fsync attempt threw EISDIR and left the temp file
        // un-fsynced; the temp-file sync is the durability commit.
        FileOutputStream(tmp).use { fos ->
            fos.write(raw.toByteArray(Charsets.UTF_8))
            fos.flush()
            fos.fd.sync()
        }
        if (!tmp.renameTo(target)) {
            tmp.delete()
            throw SecurityException("bridge-write-failed")
        }
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri {
        throw UnsupportedOperationException()
    }

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<String>?): Int {
        throw UnsupportedOperationException()
    }

    override fun update(
        uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<String>?,
    ): Int { throw UnsupportedOperationException() }

    companion object {
        const val MAX_BYTES = 131_072

        /** Serializes provider reads and the read-check-write CAS unit. */
        val STATE_LOCK = Any()

        fun signerSha256(ctx: Context): String {
            val info = ctx.packageManager.getPackageInfo(
                ctx.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            val sigs: Array<Signature>? = info.signingInfo?.apkContentsSigners
                ?: @Suppress("DEPRECATION") info.signatures
            if (sigs.isNullOrEmpty()) {
                throw SecurityException("bridge-signer-unavailable")
            }
            val digest = MessageDigest.getInstance("SHA-256")
            digest.update(sigs.first().toByteArray())
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
