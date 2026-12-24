# Public distribution returns the published bytes

AWAI-4208. Applies to every public HTTPS address whose record names a file by SHA-256 or by CID. `store.itonami.app` is
the first one that has to pass; the table below is the state of the others.

## Rules

| Id | Rule |
|---|---|
| ID-01 | **The expected value comes from the release, never from the answer.** Use the files of the verified build, or the root CID in the publication record. A manifest downloaded from the same site proves nothing about that site. |
| ID-02 | **Compare bytes.** Take the body of the HTTP 200, undo `Content-Encoding`, and compare length and SHA-256. Do not normalise HTML, and do not remove a tag before comparing. |
| ID-03 | **Only 200 counts.** A redirect that the record does not name, a 206 and any other status fail. A 304 is accepted only as a recheck of a body that already passed, with the same ETag and the same cache policy. |
| ID-04 | **The edge may compress, and nothing else.** The origin sends `Cache-Control: no-transform`. If an address ever answers with compressed bytes, all its answers carry `Vary: Accept-Encoding`, and a request for `identity` gets `identity`. |
| ID-05 | **The type is part of the file.** `Content-Type` is the one of the file; HTML says UTF-8. |
| ID-06 | **One address, one representation.** If a different representation is really wanted (another language, another image format), it gets its own address and its own hash in the record. `Vary: Accept` with a second set of bytes under one hash is not allowed. |
| ID-07 | **A page is asked for 16 ways.** `/` and `/index.html`, each with four `Accept` values (none, `*/*`, `text/html`, a browser's), each with `identity` and `gzip`. Every other file in the record is asked for with both encodings. |

Who is responsible: the build for the bytes and the record; the origin for the type, `no-transform`, ETag and `Vary`;
the edge for passing them on unchanged. Analytics, minification and e-mail obfuscation at the edge break ID-04 and stay
off for these hosts. This text does not change a DNS record, a CID, an edge setting or a signature.

## Evidence to keep with a publication

The root CID or build manifest, the time, and per request: address, `Accept`, `Accept-Encoding`, status,
`Content-Encoding`, `Content-Type`, `Cache-Control`, `Vary`, ETag, `Age`, decoded length and SHA-256, and the reason when
it failed. Both commands below print it as JSON.

## Checks

```sh
node store/site/identity.mts <root CID from the publication record> --json   # any release, from the root
node store/site/verify-publication.mjs <production output directory>          # a production build, and its APKs
node --test store/site/identity.test.mts store/site/verify-publication.test.mjs
```

The tests must refuse: a tag added under the same root, a damaged gzip body, an old page from a cache, another
release's manifest, a redirect that was not approved, a 206, and a missing `no-transform`.

## State

| Address | Expected value | Result |
|---|---|---|
| `store.itonami.app`, development sequence 3 / r109 | root `bafybeig2il3xsh5otravyl7pwsy6qy2cxo73gteij6hercxsepxsv4glpy` ([record](../otehon/itonami-store-web-entry-publication-20261121.md)) | 24/24 on 2026-12-25 (the 16 of ID-07, two with Chrome's headers, six for the other files), and each recheck. The edge compressed nothing, so ID-04's `Vary` rule was not exercised live. |
| Store APK downloads (`raw.githubusercontent.com`, pinned commit) | digest in the signed catalogue | checked by the Store on the device and by `verify-publication.mjs --downloads-only`; not by ID-07, which is for pages |
| A production Store release | build output | not published yet |
| Any other host | | not checked; add a line when it is |
