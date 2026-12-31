package network.awai.home;

import android.content.Context;
import java.util.ArrayList;
import java.util.List;
import network.awai.platform.LaunchRule.Declared;

/**
 * The declared age group for LaunchRule, held in this process only. Reading the record needs the account's proof, which
 * takes a hidden page and must not run on the main thread, so a start uses the last value read. Until the first read and
 * after a change it is unknown, and an unknown value opens nothing.
 *
 * A person can state the age group on this device, with the linked account, or both. The youngest one counts, so linking
 * an account never opens more. When a link ends by time, the age group stated with that account still counts.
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
        return value;
    }

    /** The record was not read yet or could not be read. This is not the same as "no age group". */
    static boolean unread(Context context) { return now(context) == Declared.UNREADABLE && HostAccountProvider.secure(context); }

    /** An account is linked and its link still runs. */
    static boolean settled(Context context) { return linked(context) && !ended(context); }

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
    private static synchronized boolean keep(int began, Declared read, boolean over) {
        if (began != generation) return false;
        value = read;
        if (over || read != Declared.UNREADABLE) ended = over;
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
            boolean[] over = new boolean[1];
            do {
                began = generation();
                over[0] = false;
                read = once(app, over);
            } while (!keep(began, read, over[0]));
            List<Runnable> done;
            synchronized (LaunchAge.class) {
                reading = false;
                done = new ArrayList<>(waiting);
                waiting.clear();
            }
            for (Runnable next : done) next.run();
        }, "awai-launch-age").start();
    }

    private static Declared once(Context app, boolean[] over) {
        try {
            String account = null;
            try {
                if (linked(app)) AccountProfile.remember(app, account = HostAccountProvider.patientProfileKey(app));
                else if (SetupPlatform.linkEnded(app)) account = AccountProfile.last(app);
            } catch (HostAccountProvider.LinkEnded end) {
                over[0] = true;
                account = AccountProfile.last(app);
            }
            return of(youngest(AccountProfile.load(app, AccountProfile.DEVICE).age,
                    account == null ? null : AccountProfile.load(app, account).age));
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
        } catch (Exception unavailable) { /* unreadable opens nothing */ }
        return Declared.UNREADABLE;
    }

    static AccountProfile.Age youngest(AccountProfile.Age one, AccountProfile.Age other) {
        return one == null || other != null && other.compareTo(one) < 0 ? other : one;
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
