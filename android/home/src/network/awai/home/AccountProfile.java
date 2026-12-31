package network.awai.home;

import android.content.Context;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import network.awai.platform.Integrity;
import org.json.JSONObject;

/** Home's private account state. The Android user selects the CE sandbox. */
final class AccountProfile {
    private static final int SCHEMA = 1;
    private static final String DECLARATION_SCHEME = "awai.self-declared-age.3.v1";
    static final String EARTH = "earth";
    /** The age group stated on this device without an account. No account has this key, because it is not a digest of one. */
    static final String DEVICE = "0000000000000000000000000000000000000000000000000000000000000000";
    static final Set<String> COUNTRIES = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList(Locale.getISOCountries())));
    private static final AccountProfile UNSET = new AccountProfile(null, null);

    enum Age {
        UNDER_13("under-13", 0), TEEN("13-17", 13), ADULT("18-plus", 18);

        final String code;
        final int minimumAge;
        Age(String code, int minimumAge) {
            this.code = code;
            this.minimumAge = minimumAge;
        }

        static Age fromCode(String code) throws IOException {
            for (Age age : values()) if (age.code.equals(code)) return age;
            throw new IOException("profile-unavailable");
        }
    }

    final Age age;
    final String country;

    private AccountProfile(Age age, String country) {
        this.age = age;
        this.country = country;
    }

    boolean complete() {
        return age != null && country != null;
    }

    static boolean selectedCountry(String value) {
        return EARTH.equals(value) || COUNTRIES.contains(value);
    }

    private static AtomicFile record(Context context, String key) throws IOException {
        if (!key.matches("[a-f0-9]{64}")) throw new IOException("profile-unavailable");
        return stored(context, key);
    }

    private static AtomicFile stored(Context context, String name) throws IOException {
        if (context.isDeviceProtectedStorage() || !HostAccountProvider.unlocked(context))
            throw new IOException("profile-unavailable");
        File root = new File(context.getNoBackupFilesDir(), "account-preferences-v1");
        if (!root.isDirectory() && !root.mkdir() && !root.isDirectory())
            throw new IOException("profile-unavailable");
        return new AtomicFile(new File(root, name));
    }

    private static AccountProfile read(AtomicFile file) throws Exception {
        // Let AtomicFile recover its legacy journal even when the base is absent.
        File base = file.getBaseFile();
        if (!base.exists() && !new File(base.getPath() + ".bak").exists() &&
                !new File(base.getPath() + ".new").exists()) return UNSET;
        try (FileInputStream bytes = file.openRead()) {
            String encoded = new String(Integrity.read(bytes, 1024), StandardCharsets.UTF_8);
            JSONObject json = new JSONObject(encoded);
            if (!Integer.valueOf(SCHEMA).equals(json.get("schema")) ||
                    !DECLARATION_SCHEME.equals(json.get("ageScheme")) || !(json.get("age") instanceof String) ||
                    json.length() != 4 || !json.has("country") || !encoded.equals(json.toString()))
                throw new IOException("profile-unavailable");
            // An invalid stored age is ambiguous, so it cannot be recreated.
            Age age = Age.fromCode(json.getString("age"));
            Object rawCountry = json.opt("country");
            String country = rawCountry instanceof String ? (String) rawCountry : null;
            return new AccountProfile(age, selectedCountry(country) ? country : null);
        }
    }

    /** Remembers whose link was verified last, so that the person's age group still counts when that link ends by time. */
    static synchronized void remember(Context context, String key) throws Exception {
        if (key.equals(last(context))) return;
        AtomicFile file = stored(context, "last-account");
        FileOutputStream output = file.startWrite();
        try {
            output.write(key.getBytes(StandardCharsets.UTF_8));
            output.getFD().sync();
            file.finishWrite(output);
        } catch (Exception writeFailed) {
            file.failWrite(output);
            throw writeFailed;
        }
    }

    /** The key of the account that was linked last, or null. A removal of the account must also delete this file. */
    static synchronized String last(Context context) throws Exception {
        AtomicFile file = stored(context, "last-account");
        if (!file.getBaseFile().exists() && !new File(file.getBaseFile().getPath() + ".bak").exists()) return null;
        try (FileInputStream bytes = file.openRead()) {
            String key = new String(Integrity.read(bytes, 64), StandardCharsets.UTF_8);
            if (!key.matches("[a-f0-9]{64}")) throw new IOException("profile-unavailable");
            return key;
        }
    }

    /** The account's record as the Store sees it: an age group of this device that is younger counts here too. */
    static synchronized AccountProfile counted(Context context, String key) throws Exception {
        AccountProfile account = load(context, key);
        return account.age == null ? account
                : new AccountProfile(LaunchAge.youngest(account.age, load(context, DEVICE).age), account.country);
    }

    /**
     * States the age group on this device. The caller has just had the screen lock confirmed. The account whose link
     * ended follows when it has an age group, so that the older statement does not hold the new one back.
     */
    static synchronized boolean state(Context context, String endedAccount, Age age) throws Exception {
        if (age == null) return false;
        return (endedAccount == null || follow(context, endedAccount, age)) && write(context, record(context, DEVICE), age, EARTH);
    }

    /** Changes the age group of a record that has one, and leaves an empty record empty. */
    static synchronized boolean follow(Context context, String key, Age age) throws Exception {
        AtomicFile file = record(context, key);
        AccountProfile current = read(file);
        return current.age == null || current.age == age ||
                write(context, file, age, current.country == null ? EARTH : current.country);
    }

    static synchronized boolean erase(Context context, String key) throws Exception {
        AtomicFile file = record(context, key);
        file.delete();
        return read(file).age == null;
    }

    static synchronized AccountProfile load(Context context, String key) throws Exception {
        return read(record(context, key));
    }

    /**
     * The first writer must supply both choices. Later writers can change the
     * country only; the age group goes through correct() or remove(). A losing first writer cannot change either choice.
     * All native consumers run in the Home process.
     */
    static synchronized boolean save(Context context, String key, Age selfDeclaration, String country) throws Exception {
        if (!selectedCountry(country)) return false;
        AtomicFile file = record(context, key);
        AccountProfile current = read(file);
        if ((current.age == null) != (selfDeclaration != null)) return false;
        return write(context, file, current.age == null ? selfDeclaration : current.age, country);
    }

    /**
     * Replaces the declaration the person saw. The caller has just had the screen lock confirmed.
     * A record that changed or went away in the meantime is left as it is.
     */
    static synchronized boolean correct(Context context, String key, Age seen, Age age, String country) throws Exception {
        if (seen == null || age == null || !selectedCountry(country)) return false;
        AtomicFile file = record(context, key);
        return read(file).age == seen && write(context, file, age, country);
    }

    /** Erases this account's age group and country only. The next evaluation asks for a declaration again. */
    static synchronized boolean remove(Context context, String key, Age seen) throws Exception {
        AtomicFile file = record(context, key);
        if (seen == null || read(file).age != seen) return false;
        file.delete();
        return read(file).age == null;
    }

    private static boolean write(Context context, AtomicFile file, Age age, String country) throws Exception {
        byte[] bytes = new JSONObject().put("schema", SCHEMA).put("ageScheme", DECLARATION_SCHEME).put("age", age.code)
                .put("country", country).toString().getBytes(StandardCharsets.UTF_8);
        if (!HostAccountProvider.unlocked(context)) return false;
        FileOutputStream output = file.startWrite();
        try {
            output.write(bytes);
            output.getFD().sync();
            file.finishWrite(output);
        } catch (Exception writeFailed) {
            file.failWrite(output);
            throw writeFailed;
        }
        // AtomicFile may report a rename failure through Android's logging only.
        AccountProfile committed = read(file);
        return committed.age == age && country.equals(committed.country);
    }
}
