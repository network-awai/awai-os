package network.awai.home;

import android.app.KeyguardManager;
import android.content.Context;
import android.os.UserManager;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.webkit.JavascriptInterface;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Explicit conversation snapshots for the current Android user. No grant, history of commands or automatic restore. */
public final class SessionVault {
    private static final String KEY = "awai.home.snapshot.v1";
    private static final int LIMIT = 262144;
    private static final int CATALOG_LIMIT = 4 * 1024 * 1024;
    private static final Object LOCK = new Object();
    private final Context app;
    private final AtomicFile file;
    public SessionVault(Context context) {
        app = context.getApplicationContext();
        file = new AtomicFile(new File(app.getNoBackupFilesDir(), KEY));
    }
    boolean unlocked() {
        return app.getSystemService(UserManager.class).isUserUnlocked()
            && !app.getSystemService(KeyguardManager.class).isDeviceLocked();
    }
    private SecretKey key(boolean create) throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY)) return (SecretKey) ks.getKey(KEY, null);
        if (!create || file.getBaseFile().exists()) throw new IllegalStateException();
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(KEY,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256);
        if (android.os.Build.VERSION.SDK_INT >= 28) builder.setUnlockedDeviceRequired(true);
        kg.init(builder.build());
        return kg.generateKey();
    }
    // The original key and file name are retained to open v1 snapshots in place.
    // Reading the catalog never rewrites v1 or replaces an unreadable store.
    private JSONObject read() throws Exception {
        if (!unlocked()) throw new IllegalStateException();
        if (!file.getBaseFile().exists()) return new JSONObject();
        if (file.getBaseFile().length() > CATALOG_LIMIT + 28) throw new IllegalStateException();
        byte[] bytes = file.readFully();
        if (bytes.length < 28 || bytes.length > CATALOG_LIMIT + 28) throw new IllegalStateException();
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, Arrays.copyOf(bytes, 12)));
        JSONObject data = new JSONObject(new String(c.doFinal(bytes,12,bytes.length-12), StandardCharsets.UTF_8));
        if (!unlocked()) throw new IllegalStateException();
        if (data.getInt("version") == 1) {
            JSONObject legacy = new JSONObject().put("revision","legacy")
                .put("savedAt",file.getBaseFile().lastModified()).put("content",data);
            return new JSONObject().put("legacy",legacy);
        }
        if (data.getInt("version") != 2) throw new IllegalStateException();
        return data.getJSONObject("entries");
    }

    private boolean write(JSONObject entries) throws Exception {
        byte[] clear = new JSONObject().put("version",2).put("entries",entries)
            .toString().getBytes(StandardCharsets.UTF_8);
        if (clear.length > CATALOG_LIMIT || !unlocked()) return false;
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] enc = c.doFinal(clear), iv = c.getIV();
        if (iv.length != 12 || !unlocked()) return false;
        FileOutputStream out = file.startWrite();
        try {
            out.write(iv);
            out.write(enc);
            file.finishWrite(out);
        } catch (Exception failure) {
            file.failWrite(out);
            throw failure;
        }
        return true;
    }

    // The periodic worker and every UI mutation use the same lock. A stopped or deleted
    // watch cannot be recreated by an in-flight check.
    void checkWatches(android.content.BroadcastReceiver source) {
        synchronized (LOCK) {
            try {
                if (source!=null && !LauncherWatchJob.listening(source)) return;
                JSONObject entries=read();
                boolean listening=LauncherWatchJob.reconcile(app,entries);
                if (source!=null && !listening) return;
                if (!LauncherWatchJob.needed(entries)) {
                    LauncherWatchJob.cancelIfUnused(app,entries);
                    return;
                }
                if (Thread.currentThread().isInterrupted() || !unlocked()) return;
                JSONObject current=LauncherWatchJob.sample(app);
                long now=System.currentTimeMillis();
                for (java.util.Iterator<String> ids=entries.keys(); ids.hasNext();) {
                    JSONObject watch=entries.getJSONObject(ids.next()).optJSONObject("watch");
                    if (watch!=null && (source==null || LauncherWatchJob.events(watch)))
                        LauncherWatchJob.check(watch,current,now,source==null?"periodic":"package-event");
                }
                if (!Thread.currentThread().isInterrupted() && unlocked()) write(entries);
            } catch (Exception unavailable) { /* keep last good sample, retry at next interval */ }
        }
    }

    // A badge on a fresh Home has no title, package names, or conversation identifiers.
    @JavascriptInterface public boolean hasUpdates() {
        synchronized (LOCK) {
            try {
                JSONObject entries=read();
                LauncherWatchJob.reconcile(app,entries);
                for (java.util.Iterator<String> ids=entries.keys(); ids.hasNext();) {
                    JSONObject watch=entries.getJSONObject(ids.next()).optJSONObject("watch");
                    if (watch!=null && watch.has("report")) return unlocked();
                }
            } catch (Exception refused) { return false; }
            return false;
        }
    }

    @JavascriptInterface public String watchState(String id,String revision) {
        synchronized (LOCK) {
            try {
                JSONObject entries=read();
                JSONObject watch=find(entries,id,revision).optJSONObject("watch");
                if (watch==null) return "{}";
                JSONObject state=new JSONObject().put("id",watch.getString("id"))
                    .put("events",LauncherWatchJob.events(watch))
                    .put("listening",LauncherWatchJob.events(watch) && LauncherWatchJob.reconcile(app,entries))
                    .put("scheduled",LauncherWatchJob.scheduled(app)).put("checkedAt",watch.getLong("checkedAt"))
                    .put("report",watch.optJSONObject("report"));
                return unlocked() ? state.toString() : null;
            } catch (Exception refused) { return null; }
        }
    }

    @JavascriptInterface public boolean changeWatch(String id,String revision,String operation,String expected) {
        synchronized (LOCK) {
            JSONObject entries=null;
            try {
                entries=read();
                JSONObject entry=find(entries,id,revision);
                JSONObject watch=entry.optJSONObject("watch");
                boolean events="start-events".equals(operation);
                if ((events || "start".equals(operation)) && watch==null && "".equals(expected)) {
                    JSONObject initial=LauncherWatchJob.start(app,events);
                    if (!LauncherWatchJob.schedule(app)) return false;
                    entry.put("watch",initial);
                } else if ("stop".equals(operation) && watch!=null && watch.getString("id").equals(expected)) {
                    entry.remove("watch");
                } else if ("ack".equals(operation) && watch!=null &&
                    watch.getJSONObject("report").getString("reportId").equals(expected)) {
                    watch.put("base",watch.getJSONObject("next"));
                    watch.remove("next");
                    watch.remove("report");
                } else return false;
                if (!write(entries)) return false;
                JSONObject verified=read();
                JSONObject saved=find(verified,id,revision).optJSONObject("watch");
                if ("stop".equals(operation)) return saved==null;
                if ("ack".equals(operation)) return saved!=null && !saved.has("report");
                return saved!=null && LauncherWatchJob.scheduled(app);
            } catch (Exception refused) { return false; }
            finally {
                if (entries!=null) try { LauncherWatchJob.cancelIfUnused(app,read()); }
                catch (Exception ignored) { /* an empty wakeup cannot sample */ }
            }
        }
    }

    private static JSONObject find(JSONObject entries, String id, String revision) throws Exception {
        JSONObject current = entries.getJSONObject(id);
        if (!current.getString("revision").equals(revision)) throw new IllegalStateException();
        return current;
    }

    // No JavaScript entry point. Release the file lock before matching a
    // private read-only copy. Opening a hit authenticates its revision again.
    String search(String term, int page, String openIds) {
        try {
            JSONObject entries;
            synchronized (LOCK) { entries = read(); }
            String result = SavedMatches.search(entries,term,page,openIds);
            return unlocked() ? result : null;
        } catch (Exception unavailable) { return null; }
    }

    // Only the saved-list UI reads summaries. No prompt, body, step or grant is returned here.
    @JavascriptInterface public String summaries() {
        synchronized (LOCK) {
            try {
                JSONObject entries = read();
                JSONArray result = new JSONArray();
                for (java.util.Iterator<String> ids = entries.keys(); ids.hasNext();) {
                    String id = ids.next();
                    JSONObject entry = entries.getJSONObject(id);
                    JSONObject content = entry.getJSONObject("content");
                    result.put(new JSONObject().put("savedId",id).put("revision",entry.getString("revision"))
                        .put("title",content.getString("title")).put("savedAt",entry.getLong("savedAt"))
                        .put("hasUpdate",entry.has("watch") && entry.getJSONObject("watch").has("report"))
                        .put("tabCount",content.getJSONArray("assets").length()));
                }
                return unlocked() ? result.toString() : null;
            } catch (Exception refused) { return null; }
        }
    }

    @JavascriptInterface public String open(String id, String revision) {
        synchronized (LOCK) {
            try {
                JSONObject entry = find(read(),id,revision);
                return unlocked() ? entry.getJSONObject("content").toString() : null;
            } catch (Exception refused) { return null; }
        }
    }

    // Empty id creates a new entry. A stale edit cannot resurrect a deleted entry.
    @JavascriptInterface public String put(String id, String expected, String text) {
        synchronized (LOCK) {
            try {
                if (id == null || expected == null || text == null || text.length() > LIMIT
                    || text.getBytes(StandardCharsets.UTF_8).length > LIMIT) return null;
                JSONObject data = new JSONObject(text);
                if (data.getInt("version") != 1 || data.getString("title").length() > 256 ||
                    !data.has("selected") || data.optJSONArray("assets") == null || data.optJSONArray("turns") == null)
                    return null;
                JSONObject entries = read();
                if (id.isEmpty()) {
                    if (!expected.isEmpty()) return null;
                    id = UUID.randomUUID().toString();
                } else {
                    find(entries,id,expected);
                }
                String revision = UUID.randomUUID().toString();
                JSONObject previous=entries.optJSONObject(id);
                entries.put(id,new JSONObject().put("watch",previous==null?null:previous.optJSONObject("watch")).put("revision",revision)
                    .put("savedAt",System.currentTimeMillis()).put("content",data));
                if (!write(entries)) return null;
                find(read(),id,revision);
                return new JSONObject().put("savedId",id).put("revision",revision).toString();
            } catch (Exception refused) { return null; }
        }
    }

    @JavascriptInterface public boolean remove(String id, String expected) {
        synchronized (LOCK) {
            try {
                JSONObject entries = read();
                find(entries,id,expected);
                entries.remove(id);
                if (entries.length() > 0) {
                    if (!write(entries) || read().has(id)) return false;
                    LauncherWatchJob.cancelIfUnused(app,entries);
                    return true;
                }
                if (!unlocked()) return false;
                file.delete();
                if (file.getBaseFile().exists()) return false;
                KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
                ks.load(null);
                ks.deleteEntry(KEY);
                LauncherWatchJob.cancelIfUnused(app,entries);
                return !ks.containsAlias(KEY);
            } catch (Exception refused) { return false; }
        }
    }
}
