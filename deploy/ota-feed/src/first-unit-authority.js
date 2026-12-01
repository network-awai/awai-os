import { firstUnitError } from "./first-unit.js";

const ENDPOINT = "https://authority.internal/first-unit";
const DIGEST = /^[0-9a-f]{64}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/i;
const DEVICE = /^[A-Za-z0-9_-]{1,64}$/;
const BUILD = /^[A-Za-z0-9._-]{1,128}$/;
const SUBJECT = /^[A-Za-z0-9._-]{1,128}$/;

export default {
  async fetch(request, env) {
    if (request.url !== ENDPOINT || request.method !== "POST") return firstUnitError(404);

    let scope;
    try {
      scope = await request.json();
    } catch {
      return firstUnitError(400);
    }
    const { origin, fingerprint, device, installedBuild, sha256 } = scope ?? {};
    if (typeof origin !== "string" || origin !== env.FIRST_UNIT_ORIGIN ||
        typeof fingerprint !== "string" || !FINGERPRINT.test(fingerprint) ||
        typeof device !== "string" || !DEVICE.test(device) ||
        typeof installedBuild !== "string" || !BUILD.test(installedBuild) ||
        typeof sha256 !== "string" || !DIGEST.test(sha256)) return firstUnitError(403);

    try {
      // Use a new primary-first session every time so a stopped grant is not
      // read from a delayed replica during HEAD, Range or resume.
      const grant = await env.FIRST_UNIT_POLICY.withSession("first-primary").prepare(
        "SELECT subject, generation, expires_at FROM first_unit_grants " +
        "WHERE origin = ? AND device = ? AND installed_build = ? AND sha256 = ? " +
        "AND fingerprint = ? AND state = 'active'",
      ).bind(origin, device, installedBuild, sha256, fingerprint.toLowerCase()).first();
      if (!grant || typeof grant.subject !== "string" || !SUBJECT.test(grant.subject) ||
          !Number.isSafeInteger(grant.generation) || grant.generation < 1 ||
          !Number.isSafeInteger(grant.expires_at) || grant.expires_at <= Date.now()) {
        return firstUnitError(403);
      }
      const identity = { subject: grant.subject, generation: grant.generation };
      return Response.json({ identity, grant: {
        ...identity, state: "active", expiresAt: grant.expires_at,
      } }, { headers: { "cache-control": "private, no-store" } });
    } catch {
      return firstUnitError(503);
    }
  },
};
