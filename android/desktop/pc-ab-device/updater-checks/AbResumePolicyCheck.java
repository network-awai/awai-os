// SPDX-License-Identifier: Apache-2.0
// AWAI-4295: run against a checkout patched by updater-feed.py configure-release.
package org.lineageos.updater.controller;

import java.util.HashMap;
import java.util.Map;

/** Plain-JVM check of AbResumePolicy, plus a model of boots against a fake UpdateEngine. */
public final class AbResumePolicyCheck {
    private static int failures;
    private static void check(String name, boolean ok) {
        System.out.println((ok ? "PASS " : "FAIL ") + name);
        if (!ok) failures++;
    }

    /** Fake UpdateEngine: keeps a checkpoint across "reboots" like update_engine's prefs. */
    static final class FakeEngine {
        static final int IDLE = 0, DOWNLOADING = 3, UPDATED_NEED_REBOOT = 6;
        int status = IDLE; int doneOps; final int totalOps; String payload; boolean failVerify;
        String lastType;
        FakeEngine(int totalOps) { this.totalOps = totalOps; }
        void applyPayload(String p) {
            lastType = p.equals(payload) && doneOps > 0 ? "resume" : "new";
            if (!p.equals(payload)) { payload = p; doneOps = 0; }
            status = DOWNLOADING;
        }
        void run(int ops) {               // returns when ops done or finished
            doneOps = Math.min(totalOps, doneOps + ops);
            if (doneOps == totalOps) status = failVerify ? IDLE : UPDATED_NEED_REBOOT;
        }
        void powerCut() { if (status == DOWNLOADING) status = IDLE; }
    }

    /** Model of the Updater prefs and the decision made on the reconnect snapshot. */
    static final class Device {
        final Map<String, Object> prefs = new HashMap<>();
        final FakeEngine engine; int boot = 1; boolean supported = true; int resumes;
        Device(FakeEngine e) { engine = e; }
        void startApply(String id) {
            prefs.put("installing", id); prefs.put("applyBoot", boot); engine.applyPayload(id);
        }
        void finishIfDone() {
            if (engine.status == FakeEngine.UPDATED_NEED_REBOOT) {
                prefs.put("needsReboot", prefs.remove("installing"));
                prefs.remove("resumeId"); prefs.remove("resumeCount");
            } else if (engine.status == FakeEngine.IDLE && engine.doneOps == engine.totalOps) {
                prefs.remove("installing");       // live failure in the same boot
            }
        }
        /** One boot: BOOT_COMPLETED -> reconnect -> first snapshot. */
        void reboot() {
            boot++;
            prefs.remove("needsReboot");
            String id = (String) prefs.get("installing");
            if (id == null) return;
            boolean interrupted = AbResumePolicy.isInterrupted(true,
                    engine.status == FakeEngine.IDLE, id, false, false,
                    (Integer) prefs.getOrDefault("applyBoot", -1), boot);
            if (!interrupted) return;
            prefs.remove("installing");
            int attempts = AbResumePolicy.attemptsFor(id, (String) prefs.get("resumeId"),
                    (Integer) prefs.getOrDefault("resumeCount", 0));
            if (AbResumePolicy.source(id, "local", supported) == AbResumePolicy.Source.NONE
                    || !AbResumePolicy.hasAttemptsLeft(attempts)) return;
            prefs.put("resumeId", id); prefs.put("resumeCount", attempts + 1);
            resumes++;
            startApply(id);
        }
    }

    public static void main(String[] args) {
        // Decision table.
        check("power cut mid-apply, next boot -> interrupted",
                AbResumePolicy.isInterrupted(true, true, "local", false, false, 5, 6));
        check("rollback after a finished apply: marker gone -> no resume",
                !AbResumePolicy.isInterrupted(true, true, null, false, false, 5, 6));
        check("IDLE in the same boot (apply failed) -> no resume",
                !AbResumePolicy.isInterrupted(true, true, "local", false, false, 6, 6));
        check("later IDLE, not the reconnect snapshot -> no resume",
                !AbResumePolicy.isInterrupted(false, true, "local", false, false, 5, 6));
        check("engine still DOWNLOADING after reconnect -> no resume",
                !AbResumePolicy.isInterrupted(true, false, "local", false, false, 5, 6));
        check("suspended by the user -> no resume",
                !AbResumePolicy.isInterrupted(true, true, "local", true, false, 5, 6));
        check("new install being prepared -> no resume",
                !AbResumePolicy.isInterrupted(true, true, "local", false, true, 5, 6));
        check("marker from an Updater without the boot record -> no resume",
                !AbResumePolicy.isInterrupted(true, true, "local", false, false, -1, 6));
        check("boot count unreadable -> no resume",
                !AbResumePolicy.isInterrupted(true, true, "local", false, false, 5, -1));
        check("local package -> LOCAL_FILE",
                AbResumePolicy.source("local", "local", true) == AbResumePolicy.Source.LOCAL_FILE);
        check("feed offer -> FEED (waits for a fresh feed)",
                AbResumePolicy.source("ab12", "local", true) == AbResumePolicy.Source.FEED);
        check("unsupported device -> NONE",
                AbResumePolicy.source("local", "local", false) == AbResumePolicy.Source.NONE);
        check("attempts 0..2 allowed, 3 refused",
                AbResumePolicy.hasAttemptsLeft(0) && AbResumePolicy.hasAttemptsLeft(2)
                        && !AbResumePolicy.hasAttemptsLeft(3));
        check("attempt count is per download id",
                AbResumePolicy.attemptsFor("b", "a", 3) == 0 && AbResumePolicy.attemptsFor("a", "a", 2) == 2);
        check("offer still listed, newer, allowed, installable -> resume",
                AbResumePolicy.canResumeOffer(true, true, true, true));
        check("offer withdrawn from the feed -> no resume",
                !AbResumePolicy.canResumeOffer(false, true, true, true));
        check("downgrade or same build -> no resume",
                !AbResumePolicy.canResumeOffer(true, false, true, true));
        check("URL outside the PC package policy -> no resume",
                !AbResumePolicy.canResumeOffer(true, true, false, true));
        check("blocked by InstallUtils (e.g. already installed) -> no resume",
                !AbResumePolicy.canResumeOffer(true, true, true, false));

        // Model: power cut at 25% (258/1014 ops), then boot.
        FakeEngine e = new FakeEngine(1014);
        Device d = new Device(e);
        d.startApply("local"); e.run(258); e.powerCut(); d.reboot();
        check("model: resumed without a person, engine type=resume",
                d.resumes == 1 && "resume".equals(e.lastType) && e.status == FakeEngine.DOWNLOADING);
        e.run(2000); d.finishIfDone();
        check("model: resumed apply finished, marker cleared, counters cleared",
                e.status == FakeEngine.UPDATED_NEED_REBOOT && !d.prefs.containsKey("installing")
                        && !d.prefs.containsKey("resumeCount"));
        int before = d.resumes; d.reboot();
        check("model: boot after a finished apply (or A/B rollback) does not reinstall",
                d.resumes == before);

        // Model: power cut on every boot -> bounded to three automatic resumes.
        FakeEngine e2 = new FakeEngine(1014);
        Device d2 = new Device(e2);
        d2.startApply("local");
        for (int i = 0; i < 6; i++) { e2.run(100); e2.powerCut(); d2.reboot(); }
        check("model: repeated power cuts stop after " + AbResumePolicy.MAX_AUTOMATIC_RESUMES
                + " automatic resumes (got " + d2.resumes + ")",
                d2.resumes == AbResumePolicy.MAX_AUTOMATIC_RESUMES && !d2.prefs.containsKey("installing"));

        // Model: apply fails verification in the same boot -> no loop on the next boot.
        FakeEngine e3 = new FakeEngine(10);
        e3.failVerify = true;
        Device d3 = new Device(e3);
        d3.startApply("local"); e3.run(10); d3.finishIfDone(); d3.reboot();
        check("model: failed apply is not resumed after reboot", d3.resumes == 0);

        System.out.println(failures == 0 ? "ALL PASS" : failures + " FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }
}
