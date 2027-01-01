package network.awai.platform;

/**
 * May the person at this device open an app? AWAI-181, one rule for every way to start an app from Home.
 * Installing and updating are a different question; AccountGate.store() answers it.
 */
public final class LaunchRule {
    /** What the person declared. UNREADABLE is not the same as NONE, but neither opens anything. */
    public enum Declared {
        UNREADABLE(-1), NONE(-1), UNDER_13(0), TEEN(13), ADULT(18);

        final int age;
        Declared(int age) { this.age = age; }
    }

    /** STORE_APP: installed later from the Store, or unknown. NOT_REVIEWED and TOO_YOUNG are for a declared minor. */
    public enum Outcome { OPEN, DECLARE_AGE, NOT_REVIEWED, TOO_YOUNG, STORE_APP }

    private LaunchRule() {}

    /** The browser of the Android base. It shows the same web as Awai's own browser, so it is not open when that one is closed. */
    static final String BASE_BROWSER = "org.lineageos.jelly";

    /** Does the rule judge this app: one of Awai's own list, or the browser of the base? */
    public static boolean judges(String id, boolean inAwaiList) { return inAwaiList || BASE_BROWSER.equals(id); }

    /**
     * Which browser the button of Home opens. Burauza opens the links of other apps, but its start screen has no field for an address yet,
     * so the button opens the browser of the base in its place. A browser that the person chose stays the one that opens.
     *
     * @param links the app that Android uses for links, or null; "android" is Android's list to choose from
     * @param base the browser of the base is installed and switched on
     */
    public static String browser(String links, boolean base) {
        boolean chosen = links != null && !links.equals("android") && !links.equals("network.awai.burauza");
        return base && !chosen ? BASE_BROWSER : links;
    }

    /**
     * @param listed the answer of judges(); Android's other apps open for everybody
     * @param system the app is part of the signed system image (Android accepts an update of it from the same signer only)
     * @param reviewedMinimum the approved age class of this app, or null when nobody approved one
     */
    public static Outcome decide(boolean listed, boolean system, Integer reviewedMinimum, Declared declared) {
        if (!listed) return Outcome.OPEN;
        if (!system) return Outcome.STORE_APP;
        // An age protection does not apply to an adult; an app for all ages needs no declaration.
        if (declared == Declared.ADULT || (reviewedMinimum != null && reviewedMinimum == 0)) return Outcome.OPEN;
        if (declared == null || declared.age < 0) return Outcome.DECLARE_AGE;
        if (reviewedMinimum == null) return Outcome.NOT_REVIEWED;
        return declared.age >= reviewedMinimum ? Outcome.OPEN : Outcome.TOO_YOUNG;
    }
}
