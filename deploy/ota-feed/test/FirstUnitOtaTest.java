// SPDX-License-Identifier: Apache-2.0
package org.lineageos.updater.controller;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HexFormat;

import static org.lineageos.updater.controller.FirstUnitOta.Result.*;

public final class FirstUnitOtaTest {
    private static final byte[] ZIP = HexFormat.of().parseHex("504b0506000000000000000000000000000000000000");
    private static final URI INDEX = URI.create("https://private.test/v1/pc/first-unit/pc/source/builds.json");
    private static final FirstUnitOta.Target SOURCE = new FirstUnitOta.Target("source", 100);
    private static final FirstUnitOta.Target TARGET = new FirstUnitOta.Target("target", 101);
    private static final String DIGEST = digest();

    private static String digest() {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(ZIP));
        } catch (Exception e) {
            throw new AssertionError(e);
        }
    }

    private static final class Fixture implements FirstUnitOta.Transport {
        final File directory;
        final FirstUnitOta.Offer offer = new FirstUnitOta.Offer(
                INDEX.resolve(DIGEST + ".zip"), ZIP.length, DIGEST);
        boolean authenticated = true;
        boolean allowed = true;
        boolean running = true;
        boolean changed;
        boolean signature = true;
        boolean interrupt;
        boolean ambiguous;
        boolean accepted;
        boolean mismatchedRange;
        int submits;
        long offset = -1;
        FirstUnitOta.Target recorded;
        FirstUnitOta.Target booted = SOURCE;
        FirstUnitOta.Target target = TARGET;

        Fixture(Path root, String name) {
            directory = root.resolve(name).toFile();
        }

        @Override public FirstUnitOta.Offer index(URI index) { return authenticated ? offer : null; }
        @Override public boolean authorized(FirstUnitOta.Offer offered) { return authenticated && allowed; }
        @Override public FirstUnitOta.Reply zip(FirstUnitOta.Offer offered, long from) {
            offset = from;
            byte[] bytes = Arrays.copyOfRange(ZIP, (int) from, ZIP.length);
            if (changed) bytes[0] ^= 1;
            return new FirstUnitOta.Reply() {
                @Override public boolean authenticated() { return authenticated; }
                @Override public int status() { return from == 0 ? 200 : 206; }
                @Override public String header(String name) {
                    return switch (name) {
                        case "ETag" -> offered.etag();
                        case "Content-Length" -> Integer.toString(bytes.length);
                        case "Content-Range" -> from == 0 ? null
                                : "bytes " + (mismatchedRange ? from + 1 : from) + "-" +
                                        (ZIP.length - 1) + "/" + ZIP.length;
                        default -> null;
                    };
                }
                @Override public InputStream body() {
                    return new ByteArrayInputStream(bytes) {
                        @Override public int read(byte[] destination, int start, int count) {
                            if (interrupt) {
                                running = false;
                                count = Math.min(count, 8);
                            }
                            return super.read(destination, start, count);
                        }
                    };
                }
                @Override public void close() {}
            };
        }

        FirstUnitOta.Result run() throws IOException {
            FirstUnitOta.Result state = FirstUnitOta.reconcile(recorded, booted, accepted);
            if (state != null) return state;
            return FirstUnitOta.run(INDEX, directory, this, (file, offered, authorize) -> {
                if (file.length() != offered.bytes() || !PcPackagePolicy.matchesDigest(file, offered.sha256()) ||
                        !signature || !target.newerThan(booted)) return INVALID;
                return FirstUnitOta.handoff(
                        () -> { recorded = target; return true; }, authorize,
                        () -> { submits++; if (ambiguous) throw new IllegalStateException(); },
                        () -> { accepted = true; return true; },
                        () -> { recorded = null; return true; });
            }, () -> running);
        }
    }

    private static void entryPoints(Path root) throws IOException {
        Fixture fixture = new Fixture(root, "entry-points");
        FirstUnitEntry.Enrollment[] supplied = {null};
        FirstUnitEntry entry = new FirstUnitEntry(URI.create("https://private.test"), "pc", "source",
                DIGEST, TARGET.build(), TARGET.timestamp(), 36, () -> supplied[0]);
        FirstUnitOta.Installer prepare = (file, offer, authorized) -> {
            check(file.length() == offer.bytes() && PcPackagePolicy.matchesDigest(file, offer.sha256()));
            return authorized.getAsBoolean() ? ACCEPTED : DENIED;
        };
        FirstUnitOta.Installer apply = (file, offer, authorized) -> {
            // The Android adapter passes the prepared payload via the pinned descriptor.
            check(file.length() == offer.bytes() && PcPackagePolicy.matchesDigest(file, offer.sha256()));
            return FirstUnitOta.handoff(
                    () -> { fixture.recorded = TARGET; return true; }, authorized,
                    () -> fixture.submits++, () -> { fixture.accepted = true; return true; },
                    () -> { fixture.recorded = null; return true; });
        };

        check(entry.discover(SOURCE) == null);
        check(entry.run(entry.id(), fixture.directory, apply, () -> true, true) == DENIED);
        supplied[0] = new FirstUnitEntry.Enrollment("fixture", 0, fixture);
        check(entry.discover(SOURCE) == null);
        check(entry.run(entry.id(), fixture.directory, apply, () -> true, true) == DENIED);

        supplied[0] = new FirstUnitEntry.Enrollment("fixture", 2, fixture);
        fixture.authenticated = false;
        check(entry.discover(SOURCE) == null);
        check(entry.run(entry.id(), fixture.directory, apply, () -> true, true) == DENIED);
        fixture.authenticated = true;
        check(entry.discover(SOURCE).equals(fixture.offer));
        check(entry.run(entry.id(), fixture.directory, apply, () -> true, true) == INVALID);
        check(fixture.offset == -1 && fixture.submits == 0);
        check(entry.run(entry.id(), fixture.directory, prepare, () -> true, false) == ACCEPTED);
        check(fixture.submits == 0 && fixture.recorded == null);

        fixture.allowed = false;
        check(entry.run(entry.id(), fixture.directory, apply, () -> true, true) == DENIED);
        check(fixture.submits == 0 && fixture.recorded == null);
        fixture.allowed = true;
        check(entry.run(entry.id(), fixture.directory, (file, offer, authorized) -> {
            supplied[0] = new FirstUnitEntry.Enrollment("other-subject", 2, fixture);
            return apply.install(file, offer, authorized);
        }, () -> true, true) == DENIED);
        check(fixture.submits == 0 && fixture.recorded == null);
        supplied[0] = new FirstUnitEntry.Enrollment("fixture", 2, fixture);
        check(entry.run(entry.id(), fixture.directory, apply, () -> true, true) == ACCEPTED);
        check(fixture.submits == 1 && fixture.accepted && TARGET.equals(fixture.recorded));
    }

    private static void check(boolean matched) {
        if (!matched) throw new AssertionError();
    }

    public static void main(String[] args) throws IOException {
        Path root = Files.createDirectories(Path.of(args[0]));
        Fixture normal = new Fixture(root, "normal");
        normal.interrupt = true;
        check(normal.run() == STOPPED && normal.submits == 0);
        normal.interrupt = false;
        normal.running = true;
        normal.mismatchedRange = true;
        check(normal.run() == DENIED && normal.offset == 8 && normal.submits == 0);
        normal.mismatchedRange = false;
        check(normal.run() == ACCEPTED && normal.offset == 8 && normal.submits == 1);
        check(normal.run() == ACCEPTED && normal.submits == 1);
        normal.booted = TARGET;
        check(normal.run() == INSTALLED && normal.submits == 1);

        Fixture unauthenticated = new Fixture(root, "unauthenticated");
        unauthenticated.authenticated = false;
        check(unauthenticated.run() == DENIED && unauthenticated.offset == -1 && unauthenticated.submits == 0);

        Fixture tampered = new Fixture(root, "tampered");
        tampered.changed = true;
        check(tampered.run() == INVALID && tampered.submits == 0);
        check(!new File(tampered.directory, DIGEST + ".part").exists());

        Fixture wrongSignature = new Fixture(root, "signature");
        wrongSignature.signature = false;
        check(wrongSignature.run() == INVALID && wrongSignature.submits == 0);
        Fixture sameBuild = new Fixture(root, "same-build");
        sameBuild.target = SOURCE;
        check(sameBuild.run() == INVALID && sameBuild.submits == 0);
        Fixture oldBuild = new Fixture(root, "old-build");
        oldBuild.target = new FirstUnitOta.Target("older", 99);
        check(oldBuild.run() == INVALID && oldBuild.submits == 0);

        Fixture revoked = new Fixture(root, "revoked");
        revoked.allowed = false;
        check(revoked.run() == DENIED && revoked.offset == 0 && revoked.recorded == null && revoked.submits == 0);

        Fixture ambiguous = new Fixture(root, "ambiguous");
        ambiguous.ambiguous = true;
        check(ambiguous.run() == PENDING && ambiguous.submits == 1);
        Fixture restarted = new Fixture(root, "restarted");
        restarted.recorded = ambiguous.recorded;
        check(restarted.run() == PENDING && restarted.offset == -1 && restarted.submits == 0);
        restarted.booted = new FirstUnitOta.Target("other", TARGET.timestamp());
        check(restarted.run() == PENDING && restarted.submits == 0);
        restarted.booted = TARGET;
        check(restarted.run() == INSTALLED && restarted.submits == 0);
        entryPoints(root);
        System.out.println("First-unit Android OTA host fixture: resume, reject, durable intent/receipt, restart, no replay passed");
    }
}
