package network.awai.home;

import android.app.Instrumentation;
import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import network.awai.home.AccountEligibility.CountryPolicy;
import network.awai.home.AccountEligibility.Rule;
import network.awai.home.AccountProfile.Age;
import network.awai.platform.AccountGate;
import network.awai.platform.AccountGate.Action;
import network.awai.platform.AccountGate.Decision;
import network.awai.platform.Integrity;

/** Destructive writes are limited to synthetic keys in a disposable Home APK guest. */
public final class AccountProfileInstrumentation extends Instrumentation {
    private Bundle options;
    private Context context;
    private int assertions;

    @Override public void onCreate(Bundle options) {
        super.onCreate(options);
        this.options = options;
        start();
    }

    @Override public void onStart() {
        context = getTargetContext();
        Bundle result = new Bundle();
        try {
            check("1".equals(options.getString("disposable")) &&
                    (android.os.Build.HARDWARE.contains("ranchu") || android.os.Build.HARDWARE.contains("cutf")), "disposable Android guest");
            String phase = options.getString("phase", "create");
            switch (phase) {
                case "create": create(); break;
                case "corrected": corrected();
            onDevice(); break;
                case "reopened": reopened(); break;
                case "isolated": isolated(); break;
                case "locked": locked(); break;
                default: throw new AssertionError("unknown test phase");
            }
            result.putInt("assertions", assertions);
            result.putString("phase", phase);
            finish(-1, result);
        } catch (Throwable failed) {
            result.putString("failure", failed.toString());
            finish(0, result);
        }
    }

    private void create() throws Exception {
        check(HostAccountProvider.unlocked(context), "secure unlocked guest");
        String child = key("child");
        String teen = key("teen");
        String adult = key("adult");
        check(!AccountProfile.load(context, child).complete(), "returning account initially unset");
        check(!AccountProfile.save(context, child, Age.UNDER_13, "ZZ"), "invalid ISO code");
        check(!AccountProfile.save(context, child, Age.UNDER_13, "us"), "noncanonical ISO code");
        check(!AccountProfile.save(context, child, Age.UNDER_13, null), "no explicit country selection");
        check(!AccountProfile.save(context, child, null, "US"), "no age declaration");
        check(AccountProfile.save(context, child, Age.UNDER_13, "US"), "first child declaration");
        check(AccountProfile.save(context, teen, Age.TEEN, "FR"), "first teen declaration");
        check(AccountProfile.save(context, adult, Age.ADULT, "JP"), "first adult declaration");
        check(!AccountProfile.save(context, child, Age.ADULT, "JP"), "overwrite refused");
        check(!AccountProfile.save(context, child, Age.UNDER_13, "FR"), "replayed create cannot change country");
        check("US".equals(AccountProfile.load(context, child).country), "refused write leaves country intact");
        check(AccountProfile.save(context, child, null, AccountProfile.EARTH), "explicit decentralized preference");
        profiles();
        check(!context.createDeviceProtectedStorageContext().getNoBackupFilesDir()
                .toPath().resolve("account-preferences-v1").toFile().exists(), "no device-encrypted record");
        decisions(child, teen, adult);
        race();
        corrupt();

        Bundle target = new Bundle();
        target.putString("action", Action.DISPLAY.name());
        Uri uri = Uri.parse("content://" + AccountGate.AUTHORITY);
        check(context.getContentResolver().call(uri, AccountGate.METHOD, "network.itonami.yotei", target) == null,
                "wrong package refused even with Home signature");
        check(context.getContentResolver().call(uri, "save-age", "network.itonami.yotei", target) == null,
                "no mutation IPC");
    }

    /** The Store's decision follows a correction and a removal at once; other accounts keep theirs. */
    private void corrected() throws Exception {
        long now = System.currentTimeMillis();
        Rule adultOnly = new Rule(Age.ADULT, 0);
        String account = key("fix");
        String other = key("other");
        check(AccountProfile.save(context, account, Age.ADULT, "JP") && AccountProfile.save(context, other, Age.ADULT, "FR"), "two accounts");
        decision(AccountProfile.load(context, account), adultOnly, null, null, now, Decision.ALLOW);
        check(AccountProfile.correct(context, account, Age.ADULT, Age.TEEN, "JP"), "corrected to 13-17");
        decision(AccountProfile.load(context, account), adultOnly, null, null, now, Decision.AGE_RESTRICTED);
        check(!AccountProfile.correct(context, account, Age.ADULT, Age.UNDER_13, "JP"), "correction of an old view refused");
        check(!AccountProfile.correct(context, account, Age.TEEN, Age.ADULT, "ZZ"), "invalid country refused");
        check(!AccountProfile.remove(context, account, Age.ADULT), "removal from an old view refused");
        check(AccountProfile.load(context, account).age == Age.TEEN, "refusals change nothing");
        check(AccountProfile.remove(context, account, Age.TEEN), "removed");
        decision(AccountProfile.load(context, account), adultOnly, null, null, now, Decision.ACCOUNT_REQUIRED);
        check(AccountProfile.load(context, account).country == null, "country removed too");
        check(!AccountProfile.remove(context, account, Age.TEEN) && !AccountProfile.correct(context, account, Age.TEEN, Age.ADULT, "JP"), "nothing left to change");
        check(AccountProfile.load(context, other).age == Age.ADULT && "FR".equals(AccountProfile.load(context, other).country), "other account untouched");
        check(AccountProfile.save(context, account, Age.TEEN, "JP"), "declared again");
        check(AccountProfile.remove(context, account, Age.TEEN) && AccountProfile.remove(context, other, Age.ADULT), "clean up");
    }

    /** The age group of this device, without an account and beside one (AWAI-181). */
    private void onDevice() throws Exception {
        String account = key("linked-later");
        check(AccountProfile.load(context, AccountProfile.DEVICE).age == null, "nothing stated on the device");
        check(AccountProfile.state(context, null, Age.TEEN) && AccountProfile.load(context, AccountProfile.DEVICE).age == Age.TEEN, "stated without an account");
        check(AccountProfile.counted(context, account).age == null, "the device's age group is not the account's");
        check(AccountProfile.save(context, account, Age.ADULT, "JP") && AccountProfile.counted(context, account).age == Age.TEEN, "the younger one counts");
        AccountProfile.remember(context, account);
        check(account.equals(AccountProfile.last(context)), "the last account is remembered");
        check(AccountProfile.state(context, account, Age.ADULT) && AccountProfile.counted(context, account).age == Age.ADULT, "both follow the new statement");
        check("JP".equals(AccountProfile.load(context, account).country), "the country stays");
        check(AccountProfile.erase(context, AccountProfile.DEVICE) && AccountProfile.follow(context, AccountProfile.DEVICE, Age.ADULT)
                && AccountProfile.load(context, AccountProfile.DEVICE).age == null, "an empty record stays empty");
        check(AccountProfile.erase(context, account) && AccountProfile.load(context, account).age == null, "clean up");
    }

    private void profiles() throws Exception {
        check(AccountProfile.load(context, key("child")).age == Age.UNDER_13, "child profile preserved");
        check(AccountProfile.EARTH.equals(AccountProfile.load(context, key("child")).country), "decentralized retained");
        check(AccountProfile.load(context, key("teen")).age == Age.TEEN, "teen profile isolated");
        check("FR".equals(AccountProfile.load(context, key("teen")).country), "teen country isolated");
        check(AccountProfile.load(context, key("adult")).age == Age.ADULT, "adult profile isolated");
        check("JP".equals(AccountProfile.load(context, key("adult")).country), "adult country isolated");
    }

    private void reopened() throws Exception {
        profiles();
        check(AccountProfile.save(context, key("child"), null, "US"), "country edit after reboot");
        check(!AccountProfile.save(context, key("child"), Age.ADULT, "US"), "age remains immutable after reboot");
        check(AccountProfile.save(context, key("child"), null, AccountProfile.EARTH), "country back to decentralized");
        decisions(key("child"), key("teen"), key("adult"));
    }

    private void isolated() throws Exception {
        check(!AccountProfile.load(context, key("child")).complete(), "same account key absent in another Android user");
        check(AccountProfile.save(context, key("child"), Age.ADULT, "US"), "other Android user has its own record");
        check(AccountProfile.load(context, key("child")).age == Age.ADULT, "other Android user record readable");
    }

    private void locked() throws Exception {
        check(!HostAccountProvider.unlocked(context), "device remains locked");
        refuses(() -> AccountProfile.load(context, key("child")), "locked read denied");
        refuses(() -> AccountProfile.save(context, key("child"), Age.ADULT, "US"), "locked write denied");
    }

    private void decisions(String child, String teen, String adult) throws Exception {
        long now = System.currentTimeMillis();
        Rule allAges = new Rule(Age.UNDER_13, 0);
        Rule teenager = new Rule(Age.TEEN, 0);
        Rule adultOnly = new Rule(Age.ADULT, 0);
        Rule geographic = new Rule(Age.ADULT, 7);
        CountryPolicy policy = new CountryPolicy(7, now + 1000, Collections.singleton("JP"));
        decision(AccountProfile.load(context, key("unset")), allAges, null, null, now, Decision.ACCOUNT_REQUIRED);
        decision(AccountProfile.load(context, child), allAges, null, null, now, Decision.ALLOW);
        decision(AccountProfile.load(context, child), teenager, null, null, now, Decision.AGE_RESTRICTED);
        decision(AccountProfile.load(context, teen), teenager, null, null, now, Decision.ALLOW);
        decision(AccountProfile.load(context, teen), adultOnly, null, null, now, Decision.AGE_RESTRICTED);
        decision(AccountProfile.load(context, adult), adultOnly, null, null, now, Decision.ALLOW);
        decision(AccountProfile.load(context, adult), geographic, policy, null, now, Decision.REGION_RESTRICTED);
        decision(AccountProfile.load(context, adult), geographic, policy, "FR", now, Decision.REGION_RESTRICTED);
        decision(AccountProfile.load(context, adult), geographic, policy, "invalid", now, Decision.REGION_RESTRICTED);
        decision(AccountProfile.load(context, adult), geographic, null, "JP", now, Decision.REGION_RESTRICTED);
        decision(AccountProfile.load(context, adult), geographic, policy, "JP", now + 1000, Decision.REGION_RESTRICTED);
        decision(AccountProfile.load(context, adult), geographic, policy, "JP", now, Decision.ALLOW);
        try {
            for (String selection : new String[]{"FR", AccountProfile.EARTH, "JP"}) {
                check(AccountProfile.save(context, adult, null, selection), "explicit preference change");
                decision(AccountProfile.load(context, adult), geographic, policy, "JP", now, Decision.ALLOW);
                decision(AccountProfile.load(context, adult), geographic, policy, null, now, Decision.REGION_RESTRICTED);
            }
            for (String selection : new String[]{"FR", AccountProfile.EARTH}) {
                check(AccountProfile.save(context, child, null, selection), "child preference change");
                decision(AccountProfile.load(context, child), geographic, policy, "JP", now, Decision.AGE_RESTRICTED);
            }
        } finally {
            AccountProfile.save(context, adult, null, "JP");
            AccountProfile.save(context, child, null, AccountProfile.EARTH);
        }
        check(AccountEligibility.rule("network.itonami.yotei", Action.DISPLAY, 1, key("digest"), null, null, null,
                network.awai.platform.AgeClasses.load(context), now / 1000) == null, "without a signed catalog there is no rule");
    }

    private void decision(AccountProfile profile, Rule rule, CountryPolicy policy, String jurisdiction, long now, Decision expected) {
        check(AccountEligibility.evaluate(profile, rule, policy, jurisdiction, now) == expected, "decision " + expected);
    }

    private void race() throws Exception {
        ExecutorService queue = Executors.newFixedThreadPool(4);
        CountDownLatch release = new CountDownLatch(1);
        List<Future<Boolean>> results = new ArrayList<>();
        String account = key("race");
        try {
            for (Age age : Age.values()) results.add(queue.submit(() -> {
                release.await();
                return AccountProfile.save(context, account, age, "US");
            }));
            release.countDown();
            int accepted = 0;
            for (Future<Boolean> result : results) if (result.get()) accepted++;
            check(accepted == 1 && AccountProfile.load(context, account).complete(), "one concurrent create");
        } finally {
            queue.shutdownNow();
        }
    }

    private void corrupt() throws Exception {
        String account = key("corrupt");
        File file = new File(new File(context.getNoBackupFilesDir(),
                "account-preferences-v1"), account);
        try (FileOutputStream bytes = new FileOutputStream(file)) {
            bytes.write("{\"schema\":1,\"ageScheme\":\"awai.self-declared-age.3.v1\",\"age\":\"bogus\",\"country\":\"ZZ\"}"
                    .getBytes(StandardCharsets.UTF_8));
        }
        refuses(() -> AccountProfile.load(context, account), "invalid stored age read fails");
        refuses(() -> AccountProfile.save(context, account, Age.ADULT, "US"), "invalid stored age never replaced");
    }

    private String key(String fixture) throws Exception {
        return Integrity.sha256(("AWAI-181:" + options.getString("seed", "suite") + ":" + fixture)
                .getBytes(StandardCharsets.UTF_8));
    }

    private interface Operation { void run() throws Exception; }

    private void refuses(Operation operation, String name) throws Exception {
        try {
            operation.run();
        } catch (Exception unavailable) {
            check(true, name);
            return;
        }
        check(false, name);
    }

    private void check(boolean ok, String name) {
        assertions++;
        if (!ok) throw new AssertionError(name);
    }
}
