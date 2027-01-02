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
        is(true, LaunchAge.unread(CONTEXT), "ended link before reloading last account");
        ends(ask(1), "Home noticed the end");
        is(Declared.UNDER_13, LaunchAge.now(CONTEXT), "Home noticed the end");
        is(true, LaunchAge.ended(CONTEXT), "Home noticed the end");

        // An ended link with no remembered account or no saved age group opens nothing.
        AccountProfile.last = null;
        LaunchAge.forget();
        ends(ask(1), "ended link without remembered account");
        is(Declared.NONE, LaunchAge.now(CONTEXT), "ended link without remembered account");
        is(true, LaunchAge.ended(CONTEXT), "ended link without remembered account");
        AccountProfile.last = "key";
        AccountProfile.stored = null;
        LaunchAge.forget();
        ends(ask(1), "ended link with unset age group");
        is(Declared.NONE, LaunchAge.now(CONTEXT), "ended link with unset age group");

        // Linked again: the saved age group counts again, and a proof that fails opens nothing.
        SetupPlatform.linked = true;
        SetupPlatform.ended = false;
        AccountProfile.stored = AccountProfile.Age.ADULT;
        HostAccountProvider.next = () -> "key";
        ends(ask(1), "linked again");
        is(Declared.ADULT, LaunchAge.now(CONTEXT), "linked again");
        is(false, LaunchAge.ended(CONTEXT), "linked again");
        LaunchAge.forget();
        HostAccountProvider.next = () -> { throw new java.util.concurrent.TimeoutException(); };
        ends(ask(1), "a failed proof");
        is(Declared.UNREADABLE, LaunchAge.now(CONTEXT), "a failed proof");
        is(false, LaunchAge.ended(CONTEXT), "a failed proof");

        // Account linking stays required: a never-linked device stays closed even if last-account exists.
        SetupPlatform.linked = SetupPlatform.ended = false;
        AccountProfile.stored = AccountProfile.Age.ADULT;
        AccountProfile.last = "key";
        LaunchAge.forget();
        is(Declared.NONE, LaunchAge.now(CONTEXT), "never linked before read");
        is(false, LaunchAge.unread(CONTEXT), "never linked before read");
        ends(ask(1), "never linked");
        is(Declared.NONE, LaunchAge.now(CONTEXT), "never linked even with last account");
        is(false, LaunchAge.ended(CONTEXT), "never linked");
        System.out.println("OK");
    }
}
