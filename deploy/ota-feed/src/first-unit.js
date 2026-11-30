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

// The adapters are supplied by the trusted host, outside HTTP request parsing.
// readGrant reads the current authority synchronously at the response or
// handoff boundary. A production adapter must serialize that decision with
// stop/revocation and the commit to A/B. See README.md.
export async function createFirstUnitOta({
  origin, device, installedBuild, sha256, zip, signedManifest,
  verifyManifest, readGrant, verifyPackage, startAb,
}) {
  if (typeof sha256 !== "string" || !DIGEST.test(sha256)) throw new Error("Invalid pinned OTA digest");
  // Normalize even Blob subclasses. The trusted verifier, HTTP body and
  // installer work with native immutable Blobs, never a reopened path.
  const artifact = new Blob([zip]);
  const { bytes, sha256: signedDigest } = await verifyManifest(signedManifest);
  const pin = Object.freeze({ bytes, sha256 });
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || signedDigest !== sha256 ||
      !await matchesPin(artifact, pin)) {
    throw new Error("OTA does not match the signed pin");
  }

  const prefix = `/v1/pc/first-unit/${encodeURIComponent(device)}/${encodeURIComponent(installedBuild)}`;
  const indexPath = `${prefix}/builds.json`;
  const zipPath = `${prefix}/${sha256}.zip`;
  const packageUrl = new URL(zipPath, origin);
  const url = packageUrl.href;
  const etag = `"${sha256}"`;
  const scope = Object.freeze({ device, installedBuild, sha256 });

  function denial(identity, candidateDigest) {
    if (candidateDigest !== sha256) return "digest-mismatch";
    const { subject, generation } = identity ?? {};
    if (typeof subject !== "string" || !subject ||
        !Number.isSafeInteger(generation) || generation < 1) return "identity-unavailable";
    try {
      const grant = readGrant(scope);
      if (grant?.state === "stopped" || grant?.state === "revoked") return grant.state;
      if (grant?.state !== "active") return "authorization-unavailable";
      if (grant.subject !== subject || grant.generation !== generation) return "enrollment-mismatch";
      if (!Number.isSafeInteger(grant.expiresAt)) return "authorization-unavailable";
      if (grant.expiresAt <= Date.now()) return "expired";
      return null;
    } catch {
      return "authorization-unavailable";
    }
  }

  return {
    // authenticatedDevice comes from the host authentication adapter.
    fetch(request, authenticatedDevice) {
      const head = request.method === "HEAD";
      const target = new URL(request.url);
      const index = target.pathname === indexPath;
      const candidateDigest = index ? sha256 : target.pathname === zipPath ? sha256 : null;
      if (target.origin !== packageUrl.origin || target.search || !candidateDigest) {
        return new Response(null, { status: 404, headers: HEADERS });
      }
      if (!head && request.method !== "GET") {
        return new Response(null, { status: 405, headers: { ...HEADERS, allow: "GET, HEAD" } });
      }
      if (denial(authenticatedDevice, candidateDigest)) {
        return new Response(null, { status: 403, headers: HEADERS });
      }
      if (index) {
        return new Response(head ? null : JSON.stringify([{ files: [{ url, size: bytes, sha256 }] }]), {
          headers: { ...HEADERS, "content-type": "application/json" },
        });
      }
      const headers = {
        ...HEADERS,
        "content-type": "application/zip",
        "content-length": String(bytes),
        "accept-ranges": "bytes",
        etag,
      };
      const range = request.headers.get("Range");
      const ifRange = request.headers.get("If-Range");
      if (!head && (range !== null || ifRange !== null)) {
        const bounds = range === null ? null : rangeBounds(range, bytes);
        if (!bounds || (ifRange !== null && ifRange !== etag)) {
          return new Response(null, {
            status: 416,
            headers: { ...HEADERS, "content-range": `bytes */${bytes}` },
          });
        }
        const { start, end } = bounds;
        return new Response(artifact.slice(start, end + 1), {
          status: 206,
          headers: {
            ...headers,
            "content-length": String(end - start + 1),
            "content-range": `bytes ${start}-${end}/${bytes}`,
          },
        });
      }
      return new Response(head ? null : artifact, { headers });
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
