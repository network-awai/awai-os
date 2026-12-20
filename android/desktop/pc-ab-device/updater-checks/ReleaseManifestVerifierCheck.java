// SPDX-License-Identifier: Apache-2.0
// AWAI-4294: run against a checkout patched by updater-feed.py configure-release:
//   javac -d out <Updater>/app/src/main/java/org/lineageos/updater/misc/ReleaseManifestVerifier.java \
//     updater-checks/ReleaseManifestVerifierCheck.java && java -cp out org.lineageos.updater.misc.ReleaseManifestVerifierCheck
package org.lineageos.updater.misc;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.util.Arrays;
import java.util.Base64;
import java.util.Map;

/** Plain-JVM check: only an offer pinned by a manifest signed with a release key is used. */
public final class ReleaseManifestVerifierCheck {
    private static int failures;

    private static void check(String name, boolean ok) {
        System.out.println((ok ? "PASS " : "FAIL ") + name);
        if (!ok) failures++;
    }

    private static final String SHA = "a".repeat(64);
    private static final String NAME = SHA + ".zip";

    private static String manifest(String keyId, String extra) {
        return "{\n  \"schema\": \"awai.os.release-manifest.v1\",\n  \"kind\": \"pc-ab-ota\",\n"
                + "  \"target\": \"pc-x86_64\",\n  \"keyId\": \"" + keyId + "\",\n"
                + "  \"sourceRevision\": \"" + "b".repeat(40) + "\",\n"
                + "  \"files\": {\n    \"" + NAME + "\": {\n      \"bytes\": 1234,\n      \"sha256\": \"" + SHA
                + "\"\n    }\n  }" + extra + "\n}\n";
    }

    public static void main(String[] args) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        KeyPair release = generator.generateKeyPair();
        KeyPair other = generator.generateKeyPair();
        byte[] spki = release.getPublic().getEncoded();
        String raw = Base64.getEncoder().encodeToString(Arrays.copyOfRange(spki, spki.length - 32, spki.length));
        Map<String, String> keys = Map.of("release-test", raw);

        String plain = manifest("release-test", "");
        String b64 = b64(plain);
        String sig = sign(release, plain);
        ReleaseManifestVerifier.Result ok = ReleaseManifestVerifier.verify(b64, sig, NAME, SHA, 1234, keys);
        check("a manifest signed with a release key that pins the offer is used", ok.verified && ok.policy == null);
        check("an offer without a manifest is ignored",
                !ReleaseManifestVerifier.verify(null, null, NAME, SHA, 1234, keys).verified);
        check("a manifest signed with another key is ignored",
                !ReleaseManifestVerifier.verify(b64, sign(other, plain), NAME, SHA, 1234, keys).verified);
        String changed = plain.replace("1234", "1235");
        check("a changed manifest no longer verifies",
                !ReleaseManifestVerifier.verify(b64(changed), sig, NAME, SHA, 1235, keys).verified);
        check("an offer with another size is ignored",
                !ReleaseManifestVerifier.verify(b64, sig, NAME, SHA, 1235, keys).verified);
        check("an offer with another SHA-256 is ignored",
                !ReleaseManifestVerifier.verify(b64, sig, NAME, "c".repeat(64), 1234, keys).verified);
        check("an offer with another file name is ignored",
                !ReleaseManifestVerifier.verify(b64, sig, "other.zip", SHA, 1234, keys).verified);
        String wrongKeyId = manifest("release-2026-12", "");
        check("the manifest must name the key that signed it",
                !ReleaseManifestVerifier.verify(b64(wrongKeyId), sign(release, wrongKeyId), NAME, SHA, 1234, keys).verified);
        String iso = plain.replace("pc-ab-ota", "pc-install-iso");
        check("a manifest of another kind is ignored",
                !ReleaseManifestVerifier.verify(b64(iso), sign(release, iso), NAME, SHA, 1234, keys).verified);

        String withPolicy = manifest("release-test",
                ",\n  \"policy\": {\n    \"minimumBuild\": \"1796450130\",\n    \"deadline\": \"2027-01-31T00:00:00Z\",\n    \"mandatory\": true\n  }");
        ReleaseManifestVerifier.Result policy = ReleaseManifestVerifier.verify(
                b64(withPolicy), sign(release, withPolicy), NAME, SHA, 1234, keys);
        check("the signed policy reaches the Updater", policy.verified && policy.policy != null
                && "1796450130".equals(policy.policy.minimumBuild)
                && "2027-01-31T00:00:00Z".equals(policy.policy.deadline) && policy.policy.mandatory);
        check("a policy without deferHours leaves the window to the device", policy.policy.deferHours == null
                && policy.policy.deadlineMillis() == java.time.Instant.parse("2027-01-31T00:00:00Z").toEpochMilli());
        String defer = manifest("release-test", ",\n  \"policy\": {\"mandatory\": true, \"deferHours\": 72}");
        ReleaseManifestVerifier.Result deferred = ReleaseManifestVerifier.verify(
                b64(defer), sign(release, defer), NAME, SHA, 1234, keys);
        check("AWAI-4295: a signed deferHours reaches the Updater",
                deferred.verified && deferred.policy.deferHours == 72 && deferred.policy.mandatory);
        for (String bad : new String[]{"0", "721", "1.5", "\"72\"", "-1"}) {
            String m = manifest("release-test", ",\n  \"policy\": {\"deferHours\": " + bad + "}");
            check("AWAI-4295: deferHours " + bad + " is refused",
                    !ReleaseManifestVerifier.verify(b64(m), sign(release, m), NAME, SHA, 1234, keys).verified);
        }
        String feb30 = manifest("release-test", ",\n  \"policy\": {\"deadline\": \"2027-02-30T00:00:00Z\"}");
        check("a deadline that is not a real date is refused",
                !ReleaseManifestVerifier.verify(b64(feb30), sign(release, feb30), NAME, SHA, 1234, keys).verified);
        String unknown = manifest("release-test", ",\n  \"policy\": {\"forceReboot\": true}");
        check("an unknown policy field is refused",
                !ReleaseManifestVerifier.verify(b64(unknown), sign(release, unknown), NAME, SHA, 1234, keys).verified);
        String duplicate = plain.replace("\"kind\": \"pc-ab-ota\",", "\"kind\": \"pc-install-iso\",\n  \"kind\": \"pc-ab-ota\",");
        check("a duplicate key is refused",
                !ReleaseManifestVerifier.verify(b64(duplicate), sign(release, duplicate), NAME, SHA, 1234, keys).verified);
        check("the pinned keys are the committed release keys",
                ReleaseManifestVerifier.RELEASE_KEYS.keySet().equals(java.util.Set.of("release-2026-11", "release-2026-12")));

        // AWAI-4294/4295: minimumBuild enforcement on device policy.
        check("AWAI-4294: installed below minimumBuild requires update",
                policy.policy.requiresUpdateFor("1796450129")
                        && policy.policy.isRequiredFor("1796450129"));
        String minOnly = manifest("release-test",
                ",\n  \"policy\": {\"minimumBuild\": \"1796450140\", \"mandatory\": false}");
        ReleaseManifestVerifier.Result minRes = ReleaseManifestVerifier.verify(
                b64(minOnly), sign(release, minOnly), NAME, SHA, 1234, keys);
        check("AWAI-4294: non-mandatory policy with installed < minimumBuild is required",
                minRes.verified && minRes.policy.requiresUpdateFor("1796450139")
                        && minRes.policy.isRequiredFor("1796450139"));
        check("AWAI-4294: installed equal to minimumBuild is not forced",
                !minRes.policy.requiresUpdateFor("1796450140")
                        && !minRes.policy.isRequiredFor("1796450140"));
        check("AWAI-4294: installed above minimumBuild is not forced",
                !minRes.policy.requiresUpdateFor("1796450141")
                        && !minRes.policy.isRequiredFor("1796450141"));
        check("AWAI-4294: null, empty, or non-numeric installedBuild fails closed to false",
                !minRes.policy.requiresUpdateFor(null)
                        && !minRes.policy.requiresUpdateFor("")
                        && !minRes.policy.requiresUpdateFor("eng.user"));
        String maxMin = manifest("release-test",
                ",\n  \"policy\": {\"minimumBuild\": \"99999999999999999999\"}");
        ReleaseManifestVerifier.Result maxRes = ReleaseManifestVerifier.verify(
                b64(maxMin), sign(release, maxMin), NAME, SHA, 1234, keys);
        check("AWAI-4294: 20-digit minimumBuild compares numerically without overflow",
                maxRes.verified
                        && maxRes.policy.requiresUpdateFor("99999999999999999998")
                        && !maxRes.policy.requiresUpdateFor("99999999999999999999"));
        check("AWAI-4294: mandatory=true remains required even when installed >= minimumBuild",
                policy.policy.isRequiredFor("1796450144"));

        System.out.println(failures == 0 ? "OK" : failures + " FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }

    private static String b64(String text) {
        return Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8));
    }

    private static String sign(KeyPair pair, String text) throws Exception {
        Signature signer = Signature.getInstance("Ed25519");
        signer.initSign(pair.getPrivate());
        signer.update(text.getBytes(StandardCharsets.UTF_8));
        return Base64.getEncoder().encodeToString(signer.sign());
    }
}
