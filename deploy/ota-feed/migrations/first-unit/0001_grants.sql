CREATE TABLE first_unit_grants (
    origin TEXT NOT NULL,
    device TEXT NOT NULL,
    installed_build TEXT NOT NULL,
    sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
    fingerprint TEXT NOT NULL CHECK (
        length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*'
    ),
    subject TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK (generation > 0),
    expires_at INTEGER NOT NULL CHECK (expires_at > 0),
    state TEXT NOT NULL CHECK (state IN ('active', 'stopped', 'revoked')),
    PRIMARY KEY (origin, device, installed_build, sha256)
) STRICT;
