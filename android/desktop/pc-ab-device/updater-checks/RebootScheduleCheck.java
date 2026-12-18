// SPDX-License-Identifier: Apache-2.0
// AWAI-4295: run against a checkout patched by updater-feed.py configure-release:
//   javac -d out <Updater>/app/src/main/java/org/lineageos/updater/controller/RebootSchedule.java \
//     updater-checks/RebootScheduleCheck.java && java -cp out org.lineageos.updater.controller.RebootScheduleCheck
package org.lineageos.updater.controller;

import static org.lineageos.updater.controller.RebootSchedule.Action.NOTIFY;
import static org.lineageos.updater.controller.RebootSchedule.Action.REBOOT;
import static org.lineageos.updater.controller.RebootSchedule.Action.WAIT;
import static org.lineageos.updater.controller.RebootSchedule.Action.WARN;
import static org.lineageos.updater.controller.RebootSchedule.HOUR;
import static org.lineageos.updater.controller.RebootSchedule.MINUTE;

/** Plain-JVM check of the restart notice, defer and deadline. */
public final class RebootScheduleCheck {
    private static int failures;

    private static void check(String name, boolean ok) {
        System.out.println((ok ? "PASS " : "FAIL ") + name);
        if (!ok) failures++;
    }

    // The values in res/values/awai_restart.xml.
    private static final int NORMAL = 168;
    private static final int IMPORTANT = 72;
    private static final int REMIND = 24;
    private static final long WARNING = 15 * MINUTE;
    private static final long READY = 1_800_000_000_000L;

    private static long deadline(boolean mandatory, Integer deferHours, long policyDeadline) {
        return RebootSchedule.deadline(READY, mandatory, deferHours, policyDeadline, NORMAL, IMPORTANT, WARNING);
    }

    public static void main(String[] args) {
        long normal = deadline(false, null, 0);
        long important = deadline(true, null, 0);
        check("a normal update may wait 7 days", normal == READY + 7 * 24 * HOUR);
        check("an important update must restart within 72 hours", important == READY + 72 * HOUR);
        check("a signed deferHours replaces the configured window", deadline(false, 48, 0) == READY + 48 * HOUR
                && deadline(true, 100, 0) == READY + 100 * HOUR);
        check("an earlier signed deadline wins", deadline(false, null, READY + 5 * HOUR) == READY + 5 * HOUR);
        check("a later signed deadline does not extend the window",
                deadline(true, null, READY + 500 * HOUR) == READY + 72 * HOUR);
        check("a past signed deadline still leaves the warning period",
                deadline(false, null, READY - HOUR) == READY + WARNING);
        check("an invalid signed window falls back to the important window",
                deadline(false, 0, 0) == READY + 72 * HOUR && deadline(false, 721, 0) == READY + 72 * HOUR);
        check("an invalid configuration falls back to one hour",
                RebootSchedule.deadline(READY, false, null, 0, 0, 0, WARNING) == READY + HOUR);

        check("an idle PC restarts without asking, as before",
                RebootSchedule.decide(READY, normal, READY, WARNING, true) == REBOOT);
        check("a PC in use is asked when the update is ready",
                RebootSchedule.decide(READY, normal, READY, WARNING, false) == NOTIFY);
        long later = RebootSchedule.defer(READY, normal, REMIND, WARNING);
        check("Later asks again after 24 hours", later == READY + 24 * HOUR);
        check("before the reminder nothing is shown",
                RebootSchedule.decide(READY + HOUR, normal, later, WARNING, false) == WAIT);
        check("Later never moves past the final warning",
                RebootSchedule.defer(normal - HOUR, normal, REMIND, WARNING) == normal - WARNING);
        check("the final warning comes 15 minutes before the deadline",
                RebootSchedule.decide(normal - WARNING, normal, later, WARNING, false) == WARN
                        && RebootSchedule.decide(normal - WARNING - 1, normal, normal, WARNING, false) == WAIT);
        check("the PC restarts at the deadline even while in use",
                RebootSchedule.decide(normal, normal, later, WARNING, false) == REBOOT);
        check("a deferred important update still restarts at 72 hours",
                RebootSchedule.decide(important, important,
                        RebootSchedule.defer(important - 2 * HOUR, important, REMIND, WARNING), WARNING, false) == REBOOT);

        check("the timer wakes for the reminder first",
                RebootSchedule.nextCheck(READY, normal, later, WARNING) == later);
        check("then for the final warning",
                RebootSchedule.nextCheck(later, normal, later, WARNING) == normal - WARNING);
        check("then for the deadline",
                RebootSchedule.nextCheck(normal - WARNING, normal, later, WARNING) == normal);
        check("after the deadline it checks again at once",
                RebootSchedule.nextCheck(normal + MINUTE, normal, later, WARNING) == normal + MINUTE);

        System.out.println(failures == 0 ? "OK" : failures + " FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }
}
