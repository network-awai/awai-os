package network.awai.platform;

public final class UpdateFeedTest {
    private static final String DEV = "8707b4bbca6d14338f6ef29e816a2141594b7f9a9e70f338258b00682bec0e5b";
    private static final String PRODUCT = "a67d9d2cdadf353524d8b16c8f36d666a8d4004772d835994d1031ee2e347d6f";

    public static void main(String[] args) {
        UpdateFeed dev = UpdateFeed.resolve(DEV, null);
        UpdateFeed product = UpdateFeed.resolve(PRODUCT, "shipping");
        UpdateFeed alternate = UpdateFeed.resolve(PRODUCT, "preview");
        check(dev.development && dev.scope.isEmpty(), "legacy development consent key");
        check((dev.base + "keys-envelope.json").equals(StoreTrust.URL), "development keys URL");
        check((dev.base + "pointer-envelope.json").equals(LatestPointer.URL), "development pointer URL");
        check(!product.development && product.base.equals(UpdateFeed.REPOSITORY + "main/store/latest/shipping/"),
                "explicit production destination");
        check(!product.scope.equals(dev.scope) && !product.scope.equals(alternate.scope),
                "product consent and pointer floor are scoped by channel");
        check(UpdateFeed.resolve(PRODUCT, null) == null, "old product APK has no background feed");
        check(UpdateFeed.resolve(DEV, "shipping") == null, "development root cannot select a production destination");
        check(UpdateFeed.resolve("unknown", "shipping") == null, "unrecognized root cannot select a feed");
        for (String channel : new String[]{"", "../latest", "qa/production", "dev", "development",
                "shipping\n", "https://raw.githubusercontent.com", "shipping?x"}) {
            check(UpdateFeed.resolve(PRODUCT, channel) == null, "invalid production channel");
        }
        System.out.println("16 UpdateFeed checks, 0 failures");
    }

    private static void check(boolean condition, String name) {
        if (!condition) throw new AssertionError(name);
    }
}
