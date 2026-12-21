// Runs mailbox.awai.network on an Awai node. usage: PORT=8791 node serve.mts
// It listens on loopback only; a Cloudflare Tunnel or a tailnet carries the public name to it.
import { serve } from "../topic-node/http.mts";
import { createMailbox, MAX_BODY } from "./mailbox.mts";

const port = Number(process.env.PORT ?? 8791);
const mailbox = createMailbox({
  maxStoredBytes: Number(process.env.MAILBOX_MAX_STORED_BYTES ?? 256 * 1024 * 1024),
  maxStreams: Number(process.env.MAILBOX_MAX_STREAMS ?? 4096),
});
// One byte past the limit is read, so the handler still answers 413 for a long body.
serve(mailbox, { port, maxBody: MAX_BODY + 1 });
