const DIGEST = /^[0-9a-f]{64}$/;
const HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};

async function matchesPin(zip, pin) {
  if (!(zip instanceof Blob) || zip.size !== pin.bytes) return false;
  const hash = await crypto.subtle.digest("SHA-256", await zip.arrayBuffer());
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  return digest === pin.sha256;
}

function rangeBounds(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const first = Number(match[1]);
  const last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  const start = match[1] ? first : Math.max(0, size - last);
  const end = !match[1] || !match[2] ? size - 1 : Math.min(last, size - 1);
  return start <= end ? { start, end } : null;
}

export function firstUnitDenial(identity, candidateDigest, scope, grant) {
  if (candidateDigest !== scope.sha256) return "digest-mismatch";
  const { subject, generation } = identity ?? {};
  if (typeof subject !== "string" || !subject ||
      !Number.isSafeInteger(generation) || generation < 1) return "identity-unavailable";
  if (grant?.state === "stopped" || grant?.state === "revoked") return grant.state;
  if (grant?.state !== "active") return "authorization-unavailable";
  if (grant.subject !== subject || grant.generation !== generation) return "enrollment-mismatch";
  if (!Number.isSafeInteger(grant.expiresAt)) return "authorization-unavailable";
  return grant.expiresAt <= Date.now() ? "expired" : null;
}

export function firstUnitError(status) {
  return new Response(null, { status, headers: HEADERS });
}

export function createFirstUnitDelivery({ origin, device, installedBuild, sha256, bytes }) {
  if (typeof sha256 !== "string" || !DIGEST.test(sha256) ||
      !Number.isSafeInteger(bytes) || bytes <= 0) throw new Error("Invalid OTA pin");
  const prefix = `/v1/pc/first-unit/${encodeURIComponent(device)}/${encodeURIComponent(installedBuild)}`;
  const indexPath = `${prefix}/builds.json`;
  const zipPath = `${prefix}/${sha256}.zip`;
  const url = new URL(zipPath, origin).href;
  const etag = `"${sha256}"`;

  return async function deliver(request, authorize, read) {
    const head = request.method === "HEAD";
    const target = new URL(request.url);
    const index = target.pathname === indexPath;
    if (target.origin !== origin || target.search || (!index && target.pathname !== zipPath)) {
      return firstUnitError(404);
    }
    if (!head && request.method !== "GET") {
      return new Response(null, { status: 405, headers: { ...HEADERS, allow: "GET, HEAD" } });
    }
    if (!await authorize()) return firstUnitError(403);

    const headers = {
      ...HEADERS, "content-type": "application/zip", "content-length": String(bytes),
      "accept-ranges": "bytes", etag,
    };
    const range = request.headers.get("Range");
    const ifRange = request.headers.get("If-Range");
    let bounds;
    if (!index && !head && (range !== null || ifRange !== null)) {
      bounds = range === null ? null : rangeBounds(range, bytes);
      if (!bounds || (ifRange !== null && ifRange !== etag)) {
        return new Response(null, {
          status: 416, headers: { ...HEADERS, "content-range": `bytes */${bytes}` },
        });
      }
      const { start, end } = bounds;
      headers["content-length"] = String(end - start + 1);
      headers["content-range"] = `bytes ${start}-${end}/${bytes}`;
    }
    const object = await read({ metadataOnly: index || head, bounds });
    if (object === null) return firstUnitError(503);
    if (!await authorize()) {
      if (object.body instanceof ReadableStream) await object.body.cancel();
      return firstUnitError(403);
    }
    if (index) {
      return new Response(head ? null : JSON.stringify([{ files: [{ url, size: bytes, sha256 }] }]), {
        headers: { ...HEADERS, "content-type": "application/json" },
      });
    }
    return new Response(object.body, { status: bounds ? 206 : 200, headers });
  };
}

// The apply host reads current authority synchronously at the handoff.
// A production adapter must serialize that decision with revocation and A/B.
export async function createFirstUnitOta({
  origin, device, installedBuild, sha256, zip, signedManifest,
  verifyManifest, readGrant, verifyPackage, startAb,
}) {
  const artifact = new Blob([zip]);
  const { bytes, sha256: signedDigest } = await verifyManifest(signedManifest);
  const pin = Object.freeze({ bytes, sha256 });
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || signedDigest !== sha256 ||
      !await matchesPin(artifact, pin)) throw new Error("OTA does not match the signed pin");
  const scope = Object.freeze({ device, installedBuild, sha256 });
  const deliver = createFirstUnitDelivery({ origin: new URL(origin).origin, ...scope, bytes });

  function denial(identity, candidateDigest) {
    try {
      return firstUnitDenial(identity, candidateDigest, scope, readGrant(scope));
    } catch {
      return "authorization-unavailable";
    }
  }

  return {
    fetch(request, authenticatedDevice) {
      return deliver(request, () => !denial(authenticatedDevice, sha256), ({ metadataOnly, bounds }) => ({
        body: metadataOnly ? null : bounds ? artifact.slice(bounds.start, bounds.end + 1) : artifact,
      }));
    },

    async apply(authenticatedDevice, candidateDigest, downloadedZip) {
      const identity = authenticatedDevice == null ? undefined : Object.freeze({
        subject: authenticatedDevice.subject, generation: authenticatedDevice.generation,
      });
      const rejected = reason => Object.freeze({ status: "denied", reason });
      const initialDenial = denial(identity, candidateDigest);
      if (initialDenial) return rejected(initialDenial);
      let input;
      try {
        input = Object.freeze({ zip: Object.freeze(new Blob([downloadedZip])), ...pin });
        if (!await matchesPin(input.zip, pin) || await verifyPackage(input) !== true) {
          return rejected("verification-failed");
        }
      } catch {
        return rejected("verification-failed");
      }
      const finalDenial = denial(identity, candidateDigest);
      if (finalDenial) return rejected(finalDenial);
      // startAb owns its existing durable receipt and in-flight recovery.
      return startAb(input);
    },
  };
}
