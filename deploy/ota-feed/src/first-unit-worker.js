import { createFirstUnitDelivery, firstUnitDenial, firstUnitError } from "./first-unit.js";

async function readPrivateObject(bucket, pin, { metadataOnly, bounds }) {
  const range = bounds && { offset: bounds.start, length: bounds.end - bounds.start + 1 };
  const object = metadataOnly
    ? await bucket.head(pin.key)
    : await bucket.get(pin.key, range ? { range } : undefined);
  const encoding = object?.httpMetadata?.contentEncoding;
  const expectedRange = range ?? { offset: 0, length: pin.bytes };
  if (!object || object.version !== pin.version || object.size !== pin.bytes ||
      (encoding && encoding !== "identity") || (!metadataOnly && !object.body) ||
      ((range || object.range) && (object.range?.offset !== expectedRange.offset ||
        object.range?.length !== expectedRange.length))) {
    if (object?.body) await object.body.cancel();
    return null;
  }
  return { body: metadataOnly ? null : object.body };
}

export async function fetchFirstUnit(request, env, origin) {
  try {
    const pin = JSON.parse(env.FIRST_UNIT_ARTIFACT);
    if (typeof pin.device !== "string" || typeof pin.installedBuild !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(pin.device) ||
        !/^[A-Za-z0-9._-]{1,128}$/.test(pin.installedBuild) ||
        typeof pin.key !== "string" || !pin.key || typeof pin.version !== "string" || !pin.version ||
        !env.FIRST_UNIT_BUCKET || !env.FIRST_UNIT_AUTHORITY) return firstUnitError(503);

    const scope = { device: pin.device, installedBuild: pin.installedBuild, sha256: pin.sha256 };
    const deliver = createFirstUnitDelivery({ origin, ...scope, bytes: pin.bytes });
    // Trust Cloudflare's incoming connection metadata only. The authority
    // maps that credential to an app-scoped subject and reads the live grant.
    const tls = request.cf?.tlsClientAuth;
    const fingerprint = tls?.certFingerprintSHA256;
    let authenticatedDevice;
    async function authorize() {
      if (tls?.certPresented !== "1" || tls.certVerified !== "SUCCESS" ||
          tls.certRevoked !== "0" || typeof fingerprint !== "string" ||
          !/^[0-9a-f]{64}$/i.test(fingerprint)) return false;
      try {
        const response = await env.FIRST_UNIT_AUTHORITY.fetch("https://authority.internal/first-unit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ origin, fingerprint, ...scope }),
        });
        if (!response.ok) return false;
        const { identity, grant } = await response.json();
        if (firstUnitDenial(identity, pin.sha256, scope, grant)) return false;
        if (authenticatedDevice && (authenticatedDevice.subject !== identity.subject ||
            authenticatedDevice.generation !== identity.generation)) return false;
        authenticatedDevice = identity;
        return true;
      } catch {
        return false;
      }
    }
    return await deliver(request, authorize, input => readPrivateObject(env.FIRST_UNIT_BUCKET, pin, input));
  } catch {
    return firstUnitError(503);
  }
}
