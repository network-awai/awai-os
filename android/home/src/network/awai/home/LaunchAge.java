package network.awai.home;

import android.content.Context;
import network.awai.platform.LaunchRule.Declared;

/**
 * The declared age group for LaunchRule, held in this process only. Reading the record needs the account's proof, which
 * takes a hidden page and must not run on the main thread, so a start uses the last value read. Until the first read,
 * after a change and after an account was unlinked it is unknown, and an unknown value opens nothing.
 */
final class LaunchAge {
    private static Declared value = Declared.UNREADABLE;
    private static int generation;

    private LaunchAge() {}

    private static boolean linked(Context context) {
        return "linked".equals(context.getSharedPreferences("android-setup-v1", 0).getString("account", "unlinked"));
    }

    static synchronized Declared now(Context context) {
        return linked(context) ? value : Declared.NONE;
    }

    /** Call this before the record or the linked account changes. */
    static synchronized void forget() {
        generation++;
        value = Declared.UNREADABLE;
    }

    private static synchronized int generation() { return generation; }

    /** A read that began before a change must not bring the old value back. */
    private static synchronized void keep(int began, Declared read) {
        if (began == generation) value = read;
    }

    /** Reads the record in the background, then runs {@code then} there. */
    static void read(Context context, Runnable then) {
        Context app = context.getApplicationContext();
        new Thread(() -> {
            int began = generation();
            Declared read = Declared.UNREADABLE;
            try {
                if (linked(app)) read = of(AccountProfile.load(app, HostAccountProvider.profileKey(app)).age);
            } catch (InterruptedException stopped) {
                Thread.currentThread().interrupt();
            } catch (Exception unavailable) { /* unreadable opens nothing */ }
            keep(began, read);
            if (then != null) then.run();
        }, "awai-launch-age").start();
    }

    private static Declared of(AccountProfile.Age age) {
        if (age == null) return Declared.NONE;
        switch (age) {
            case ADULT: return Declared.ADULT;
            case TEEN: return Declared.TEEN;
            default: return Declared.UNDER_13;
        }
    }
}
