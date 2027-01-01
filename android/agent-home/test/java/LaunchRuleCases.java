package network.awai.platform;

import network.awai.platform.LaunchRule.Declared;
import network.awai.platform.LaunchRule.Outcome;

/** AWAI-181: the three age groups, "not declared" and "unreadable", for each kind of app. */
public final class LaunchRuleCases {
    private static int failed;

    private static void same(String what, Object expected, Object actual) {
        if (expected != actual) { failed++; System.out.println(what + ": expected " + expected + ", got " + actual); }
    }

    /** The rule before AWAI-181: every app of Awai's own list stayed closed, for everybody. */
    private static boolean before(boolean listed) { return !listed; }

    public static void main(String[] none) {
        for (Declared who : Declared.values()) {
            boolean known = who != Declared.NONE && who != Declared.UNREADABLE;
            Outcome unreviewed = who == Declared.ADULT ? Outcome.OPEN : known ? Outcome.NOT_REVIEWED : Outcome.DECLARE_AGE;
            same("system app, " + who, unreviewed, LaunchRule.decide(true, true, null, who));
            same("Store app, " + who, Outcome.STORE_APP, LaunchRule.decide(true, false, null, who));
            same("Store app with a class, " + who, Outcome.STORE_APP, LaunchRule.decide(true, false, 0, who));
            same("Android app outside the list, " + who, Outcome.OPEN, LaunchRule.decide(false, true, null, who));
            same("system app for all ages, " + who, Outcome.OPEN, LaunchRule.decide(true, true, 0, who));
        }
        same("13 and over, under 13", Outcome.TOO_YOUNG, LaunchRule.decide(true, true, 13, Declared.UNDER_13));
        same("13 and over, 13 to 17", Outcome.OPEN, LaunchRule.decide(true, true, 13, Declared.TEEN));
        same("18 and over, 13 to 17", Outcome.TOO_YOUNG, LaunchRule.decide(true, true, 18, Declared.TEEN));
        same("18 and over, not declared", Outcome.DECLARE_AGE, LaunchRule.decide(true, true, 18, Declared.NONE));
        same("18 and over, unreadable", Outcome.DECLARE_AGE, LaunchRule.decide(true, true, 18, Declared.UNREADABLE));
        same("no answer at all", Outcome.DECLARE_AGE, LaunchRule.decide(true, true, 13, null));
        // The browser of the base has no row in the age table: closed for a minor and without an age group, open for an adult.
        String browser = "org.lineageos.jelly";
        for (Declared who : Declared.values()) {
            Outcome expected = who == Declared.ADULT ? Outcome.OPEN
                    : who == Declared.NONE || who == Declared.UNREADABLE ? Outcome.DECLARE_AGE : Outcome.NOT_REVIEWED;
            same("browser of the base, " + who, expected, LaunchRule.decide(LaunchRule.judges(browser, false), true, null, who));
            for (String other : new String[] {"org.lineageos.glimpse", "org.lineageos.jelly.other", "com.android.settings", ""})
                same(other + ", " + who, Outcome.OPEN, LaunchRule.decide(LaunchRule.judges(other, false), true, null, who));
        }
        // The browser button: {the app for links, the browser of the base is there, what opens}.
        for (Object[] row : new Object[][] {
                {"network.awai.burauza", true, "org.lineageos.jelly"}, {"network.awai.burauza", false, "network.awai.burauza"},
                {"org.example.browser", true, "org.example.browser"}, {"org.example.browser", false, "org.example.browser"},
                {"org.lineageos.jelly", true, "org.lineageos.jelly"},
                {"android", true, "org.lineageos.jelly"}, {"android", false, "android"}, {null, true, "org.lineageos.jelly"}, {null, false, null}})
            same("browser button, links with " + row[0] + ", base " + row[1], row[2], LaunchRule.browser((String) row[0], (Boolean) row[1]));
        // Control: the old rule kept an adult out of an app of the system image.
        if (before(true) || LaunchRule.decide(true, true, null, Declared.ADULT) != Outcome.OPEN) {
            failed++; System.out.println("control: the old rule and the new one agree about an adult");
        }
        System.out.println(failed == 0 ? "OK" : failed + " failed");
    }
}
