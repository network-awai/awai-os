package network.awai.home;

import android.content.Context;

final class AccountProfile {
    enum Age { UNDER_13, TEEN, ADULT }
    static final String DEVICE = "device";
    static volatile Age stored, device;
    static volatile String last;
    final Age age;

    private AccountProfile(Age age) { this.age = age; }
    static AccountProfile load(Context context, String key) {
        return new AccountProfile(DEVICE.equals(key) ? device : stored);
    }
    static String last(Context context) { return last; }
    static void remember(Context context, String key) {
        last = key;
    }
}
