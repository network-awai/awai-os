package network.awai.home;

import android.content.Context;

final class AccountProfile {
    enum Age { UNDER_13, TEEN, ADULT }
    static volatile Age stored;
    final Age age;

    private AccountProfile(Age age) { this.age = age; }
    static AccountProfile load(Context context, String key) { return new AccountProfile(stored); }
}
