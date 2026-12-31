package network.awai.home;

import android.content.Context;

/** Stands in for the account's proof: each read takes the next step the test prepared. */
final class HostAccountProvider {
    static final class LinkEnded extends Exception {}
    interface Proof { String key() throws Exception; }
    static volatile Proof next;
    static int reads;
    static boolean secure(Context context) { return true; }

    static String patientProfileKey(Context context) throws Exception {
        synchronized (HostAccountProvider.class) { reads++; }
        return next.key();
    }
}
