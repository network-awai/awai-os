package network.awai.home;

import android.content.Context;
import java.util.ArrayList;
import java.util.List;
import network.awai.platform.LaunchRule.Declared;

/**
 * The declared age group for LaunchRule, held in this process only. Reading the record needs the account's proof, which
 * takes a hidden page and must not run on the main thread, so a start uses the last value read. Until the first read,
 * after a change and after an account was unlinked it is unknown, and an unknown value opens nothing.
 */
final class LaunchAge {
    private static Declared value = Declared.UNREADABLE;
    private static int generation;
    private static boolean reading, ended;
    private static final List<Runnable> waiting = new ArrayList<>();

    private LaunchAge() {}

    static boolean linked(Context context) {
        return SetupPlatform.linked(context);
    }

    static synchronized Declared now(Context context) {
        return linked(context) ? value : Declared.NONE;
    }

    /** Linked, but the record was not read yet or could not be read. This is not the same as "no age group". */
    static boolean unread(Context context) { return now(context) == Declared.UNREADABLE; }

    /** An account was linked here before, and that link is over. */
    static boolean ended(Context context) {
        synchronized (LaunchAge.class) { if (ended) return true; }
        return SetupPlatform.linkEnded(context);
    }

    /** Call this before the record or the linked account changes. */
    static synchronized void forget() {
        generation++;
        ended = false;
        value = Declared.UNREADABLE;
    }

    private static synchronized int generation() { return generation; }

    /** A read that began before a change must not bring the old value back. */
    private static synchronized boolean keep(int began, Declared read) {
        if (began != generation) return false;
        value = read;
        if (read != Declared.UNREADABLE) ended = false;
        return true;
    }

    /** Reads the record in the background, then runs {@code then} there. Requests during a read wait for that read. */
    static void read(Context context, Runnable then) {
        Context app = context.getApplicationContext();
        synchronized (LaunchAge.class) {
            if (then != null) waiting.add(then);
            if (reading) return;
            reading = true;
        }
        new Thread(() -> {
            int began;
            Declared read;
            do {
                began = generation();
                read = once(app);
            } while (!keep(began, read));
            List<Runnable> done;
            synchronized (LaunchAge.class) {
                reading = false;
                done = new ArrayList<>(waiting);
                waiting.clear();
            }
            for (Runnable next : done) next.run();
        }, "awai-launch-age").start();
    }

    private static Declared once(Context app) {
        try {
            if (linked(app)) return of(AccountProfile.load(app, HostAccountProvider.patientProfileKey(app)).age);
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
        } catch (HostAccountProvider.LinkEnded over) {
            synchronized (LaunchAge.class) { ended = true; }
        } catch (Exception unavailable) { /* unreadable opens nothing */ }
        return Declared.UNREADABLE;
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
