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

        String repository = "https://store-qa.example.net/awai/releases/";
        String revision = "0123456789abcdef0123456789abcdef01234567";
        String distribution = repository + revision + "/store/distribution/";
        String release = distribution + "rel-20261201-r17/";
        UpdateFeed limited = UpdateFeed.resolve(PRODUCT, "shipping\n" + repository);
        check(limited != null && limited.base.equals(repository + "main/store/latest/shipping/"),
                "limited feed has a fixed latest path");
        check(!limited.scope.equals(product.scope), "new repository cannot inherit consent or its pointer floor");
        check(product.scope.equals(UpdateFeed.resolve(PRODUCT, "shipping\n" + UpdateFeed.REPOSITORY).scope),
                "explicit public default retains the existing consent and floor");
        check(UpdateFeed.resolve(DEV, "shipping\n" + repository) == null, "development root cannot use a product base");
        check(limited.permitsFetch(limited.base + "keys-envelope.json"), "exact mutable key list accepted");
        check(limited.permitsFetch(limited.base + "pointer-envelope.json"), "exact mutable pointer accepted");
        check(limited.permitsFetch(release + "app.apk"), "commit-pinned release accepted");
        for (String wrong : new String[]{limited.base + "catalog-envelope.json",
                repository + "main/store/latest/preview/pointer-envelope.json",
                distribution + "dev/app.apk", release + "../app.apk", release + "%2e%2e/app.apk",
                release + "app.apk?key=1", release + "app.apk#part",
                release.replace("/awai/releases/", "/awai/other/") + "app.apk",
                release.replace("store-qa.example.net", "another.example.net") + "app.apk"}) {
            check(!limited.permitsFetch(wrong), "unapproved fetch URL");
        }
        for (String wrong : new String[]{"http://store-qa.example.net/", "https://store-qa.example.net:443/",
                "https://user@store-qa.example.net/", "https://store-qa.example.net/../",
                "https://store-qa.example.net/a%2fb/", "https://store-qa.example.net/awai?flag/",
                "https://store-qa.example.net/awai", repository + "\n"}) {
            check(UpdateFeed.resolve(PRODUCT, "shipping\n" + wrong) == null, "invalid product repository");
        }
        System.out.println("UpdateFeed checks passed");
    }

    private static void check(boolean condition, String name) {
        if (!condition) throw new AssertionError(name);
    }
}
