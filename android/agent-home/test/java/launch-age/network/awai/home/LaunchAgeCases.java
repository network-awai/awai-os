package network.awai.home;

import android.content.Context;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import network.awai.platform.LaunchRule.Declared;

/** The age group while its record is being read (AWAI-181). */
public final class LaunchAgeCases {
    private static final Context CONTEXT = new Context();

    private static void is(Object expected, Object actual, String what) {
        if (!expected.equals(actual)) throw new AssertionError(what + ": expected " + expected + ", got " + actual);
    }

    private static CountDownLatch ask(int times) {
        CountDownLatch done = new CountDownLatch(times);
        for (int i = 0; i < times; i++) LaunchAge.read(CONTEXT, done::countDown);
        return done;
    }

    private static void ends(CountDownLatch done, String what) throws Exception {
        if (!done.await(5, TimeUnit.SECONDS)) throw new AssertionError(what + ": no answer");
    }

    public static void main(String[] args) throws Exception {
        // Not read yet is unknown, never "no age group".
        AccountProfile.stored = AccountProfile.Age.ADULT;
        is(Declared.UNREADABLE, LaunchAge.now(CONTEXT), "before the first read");
        is(true, LaunchAge.unread(CONTEXT), "before the first read");

        // A slow proof: five taps share one read, and all get its answer.
        CountDownLatch slow = new CountDownLatch(1);
        HostAccountProvider.next = () -> { slow.await(); return "key"; };
        CountDownLatch taps = ask(5);
        is(false, taps.await(100, TimeUnit.MILLISECONDS), "a slow read");
        is(true, LaunchAge.unread(CONTEXT), "during a slow read");
        slow.countDown();
        ends(taps, "a slow read");
        is(Declared.ADULT, LaunchAge.now(CONTEXT), "after a slow read");
        is(1, HostAccountProvider.reads, "reads for five taps");

        // The age group changes during a read: the old value never comes back, and the waiting tap gets the new one.
        CountDownLatch began = new CountDownLatch(1), changed = new CountDownLatch(1);
        HostAccountProvider.next = () -> { began.countDown(); changed.await(); return "key"; };
        LaunchAge.forget();
        CountDownLatch tap = ask(1);
        ends(began, "a read that is overtaken");
        LaunchAge.forget();
        AccountProfile.stored = AccountProfile.Age.UNDER_13;
        changed.countDown();
        ends(tap, "a read that is overtaken");
        is(Declared.UNDER_13, LaunchAge.now(CONTEXT), "after a change during a read");
        is(3, HostAccountProvider.reads, "an overtaken read is repeated once");

        // A failed read opens nothing and says so; it is not an end of the link.
        LaunchAge.forget();
        HostAccountProvider.next = () -> { throw new java.util.concurrent.TimeoutException(); };
        ends(ask(1), "a failed read");
        is(true, LaunchAge.unread(CONTEXT), "after a failed read");
        is(false, LaunchAge.ended(CONTEXT), "after a failed read");

        // The link ends by time: the age group stated with that account still counts, before and after Home noticed the end.
        HostAccountProvider.next = () -> "key";
        ends(ask(1), "a link that runs");
        HostAccountProvider.next = () -> { throw new HostAccountProvider.LinkEnded(); };
        ends(ask(1), "a link that ended");
        is(Declared.UNDER_13, LaunchAge.now(CONTEXT), "after the end of the link");
        is(true, LaunchAge.ended(CONTEXT), "after the end of the link");
        LaunchAge.forget();
        SetupPlatform.linked = false;
        SetupPlatform.ended = true;
        ends(ask(1), "Home noticed the end");
        is(Declared.UNDER_13, LaunchAge.now(CONTEXT), "Home noticed the end");
        is(true, LaunchAge.ended(CONTEXT), "Home noticed the end");

        // The age group of this device never opens more than the one of the account, nor the other way round.
        AccountProfile.device = AccountProfile.Age.ADULT;
        ends(ask(1), "18+ on the device, under 13 with the account");
        is(Declared.UNDER_13, LaunchAge.now(CONTEXT), "18+ on the device, under 13 with the account");
        SetupPlatform.linked = true;
        AccountProfile.stored = AccountProfile.Age.ADULT;
        AccountProfile.device = AccountProfile.Age.TEEN;
        HostAccountProvider.next = () -> "key";
        ends(ask(1), "linked again");
        is(Declared.TEEN, LaunchAge.now(CONTEXT), "13-17 on the device, 18+ with the account");
        is(false, LaunchAge.ended(CONTEXT), "linked again");

        // A linked account without an age group: the device's counts. A proof that fails opens nothing all the same.
        AccountProfile.stored = null;
        LaunchAge.forget();
        ends(ask(1), "an account without an age group");
        is(Declared.TEEN, LaunchAge.now(CONTEXT), "an account without an age group");
        LaunchAge.forget();
        HostAccountProvider.next = () -> { throw new java.util.concurrent.TimeoutException(); };
        ends(ask(1), "a failed proof");
        is(Declared.UNREADABLE, LaunchAge.now(CONTEXT), "a failed proof");

        // No account at all.
        SetupPlatform.linked = SetupPlatform.ended = false;
        AccountProfile.last = null;
        AccountProfile.stored = AccountProfile.Age.ADULT;
        ends(ask(1), "no account");
        is(Declared.TEEN, LaunchAge.now(CONTEXT), "the device's age group without an account");
        AccountProfile.device = null;
        ends(ask(1), "nothing stated");
        is(Declared.NONE, LaunchAge.now(CONTEXT), "nothing stated");
        System.out.println("OK");
    }
}
