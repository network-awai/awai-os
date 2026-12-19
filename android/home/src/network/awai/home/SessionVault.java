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

/** One explicit snapshot per Android user. No grant, history of commands or automatic restore. */
public final class SessionVault {
    private static final String KEY = "awai.home.snapshot.v1";
    private static final int LIMIT = 262144;
    private final Context app;
    private final AtomicFile file;
    public SessionVault(Context context) {
        app = context.getApplicationContext();
        file = new AtomicFile(new File(app.getNoBackupFilesDir(), KEY));
    }
    private boolean unlocked() {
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
    @JavascriptInterface public synchronized boolean exists() { return unlocked() && file.getBaseFile().exists(); }
    @JavascriptInterface public synchronized boolean save(String text, boolean replace) {
        if (!unlocked() || text == null || text.length() > LIMIT || (exists() && !replace)) return false;
        FileOutputStream out = null;
        try {
            byte[] clear = text.getBytes(StandardCharsets.UTF_8);
            if (clear.length > LIMIT) return false;
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key(true));
            byte[] enc = c.doFinal(clear), iv = c.getIV();
            if (iv.length != 12 || !unlocked()) return false;
            out = file.startWrite();
            out.write(iv); out.write(enc);
            file.finishWrite(out);
            out = null;
            return text.equals(load());
        } catch (Exception e) {
            if (out != null) file.failWrite(out);
            return false;
        }
    }
    @JavascriptInterface public synchronized String load() {
        if (!unlocked() || file.getBaseFile().length() > LIMIT + 28) return null;
        try {
            byte[] bytes = file.readFully();
            if (bytes.length < 28 || bytes.length > LIMIT + 28) return null;
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, Arrays.copyOf(bytes, 12)));
            String text = new String(c.doFinal(bytes, 12, bytes.length - 12), StandardCharsets.UTF_8);
            return unlocked() ? text : null;
        } catch (Exception e) { return null; }
    }
    @JavascriptInterface public synchronized boolean forget() {
        if (!unlocked()) return false;
        try {
            file.delete();
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            ks.deleteEntry(KEY);
            return !file.getBaseFile().exists() && !ks.containsAlias(KEY);
        } catch (Exception unavailable) { return false; }
    }
}
