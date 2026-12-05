// Runs relay.awai.network on an Awai node. usage: PORT=8790 node serve.mts
// It listens on loopback only; a Cloudflare Tunnel or a tailnet carries the public name to it.
import { serve } from "../../topic-node/http.mts";
import { createRelay, MAX_BODY } from "./relay.mts";

const port = Number(process.env.PORT ?? 8790);
const relay = createRelay({
  maxStoredBytes: Number(process.env.RELAY_MAX_STORED_BYTES ?? 64 * 1024 * 1024),
  maxStreams: Number(process.env.RELAY_MAX_STREAMS ?? 4096),
});
// One byte past the limit is read, so the handler still answers 413 for a long body.
serve(relay, { port, maxBody: MAX_BODY + 1 });
