// SPDX-License-Identifier: Apache-2.0
package org.lineageos.updater.controller;

import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import javax.net.ssl.SSLSocketFactory;

public final class FirstUnitEnrollmentTest {
    private static final long NOW = 1000;
    private static final Clock CLOCK = Clock.fixed(Instant.ofEpochMilli(NOW), ZoneOffset.UTC);
    private static final String ALIAS = "awai-fixture";
    private static final String PIN = "a".repeat(64);
    private static final String FINGERPRINT = "b".repeat(64);

    private static FirstUnitEnrollment.Grant grant(long generation, long expiresAt) {
        return new FirstUnitEnrollment.Grant(URI.create("https://private.test"), PIN, "target",
                101, 36, "fixture", generation, expiresAt, ALIAS, FINGERPRINT);
    }

    private static final class DiskFixture implements FirstUnitEnrollment.Store {
        final Path file;
        boolean rejectActive;
        int lookups;
        boolean hasKey = true;

        DiskFixture(Path file) {
            this.file = file;
        }

        FirstUnitEnrollment open() {
            return new FirstUnitEnrollment(this, approved -> {
                lookups++;
                check(ALIAS.equals(approved.alias()) && FINGERPRINT.equals(approved.fingerprint()));
                return hasKey ? (SSLSocketFactory) SSLSocketFactory.getDefault() : null;
            }, CLOCK);
        }

        @Override public FirstUnitEnrollment.State read() throws IOException {
            if (!Files.exists(file)) return null;
            String[] parts = Files.readString(file).split(" ");
            FirstUnitEnrollment.Phase phase = FirstUnitEnrollment.Phase.valueOf(parts[0]);
            long generation = Long.parseLong(parts[1]);
            return new FirstUnitEnrollment.State(phase, generation,
                    phase == FirstUnitEnrollment.Phase.ACTIVE ? grant(generation, Long.parseLong(parts[2])) : null);
        }

        @Override public boolean commit(FirstUnitEnrollment.State state) throws IOException {
            if (rejectActive && state.phase() == FirstUnitEnrollment.Phase.ACTIVE) return false;
            Files.writeString(file, state.phase() + " " + state.generation() + " " +
                    (state.grant() == null ? 0 : state.grant().expiresAt()));
            return true;
        }
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError();
    }

    public static void main(String[] args) throws IOException {
        Path state = Path.of(args[0], "registration");
        DiskFixture disk = new DiskFixture(state);
        FirstUnitEnrollment a = disk.open();
        FirstUnitEnrollment.Grant original = grant(2, NOW + 100);
        check(a.current() == null && a.credential(original) == null && disk.lookups == 0);
        check(a.register(() -> original));
        check(disk.open().current().equals(original) && disk.open().credential(original) != null);
        check(disk.open().credential(grant(1, NOW + 100)) == null);
        disk.hasKey = false;
        check(disk.open().credential(original) == null);
        disk.hasKey = true;

        check(a.revoke() && disk.open().current() == null);
        check(!disk.open().register(() -> original));
        check(disk.read().phase() == FirstUnitEnrollment.Phase.PENDING && disk.read().generation() == 2);
        check(disk.open().current() == null && disk.open().credential(original) == null);
        check(disk.open().register(() -> grant(3, NOW + 100)));
        check(disk.open().clear() && disk.open().current() == null);
        check(disk.read().phase() == FirstUnitEnrollment.Phase.CLEARED && disk.read().generation() == 3);

        check(!disk.open().register(() -> grant(4, NOW - 1)) && disk.open().current() == null);
        check(!disk.open().register(() -> { throw new IOException("authority unavailable"); }));
        check(disk.read().phase() == FirstUnitEnrollment.Phase.PENDING);
        disk.rejectActive = true;
        check(!disk.open().register(() -> grant(4, NOW + 100)));
        check(disk.read().phase() == FirstUnitEnrollment.Phase.PENDING && disk.open().current() == null);
        disk.rejectActive = false;
        check(disk.open().register(() -> grant(4, NOW + 100)));

        Files.writeString(state, "ACTIVE 4 " + (NOW - 1));
        check(disk.open().current() == null);
        Files.writeString(state, "corrupted fixture");
        check(disk.open().current() == null && disk.open().credential(original) == null);
        Files.delete(state);
        check(disk.open().current() == null);
        System.out.println("First-unit enrollment: restart, missing/corrupt, credential, expiry, old generation, revoke/clear and pending passed");
    }
}
