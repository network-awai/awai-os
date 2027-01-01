import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchAppStoreSync } from "../../store/site/correspondence.mts";
import { validateSmdpHostPolicy } from "../awai-esim-ntn/src/euicc-lpa.mts";
import { CUTTLEFISH_TEST_SMDP_POLICY } from "../awai-esim-ntn/src/cuttlefish-harness.mts";
import { isPrivateOrLoopbackHost } from "./private-host.mts";
import hosts from "./private-hosts.json" with { type: "json" };

const isName = (host: string) => !/^[\[\d.]+$|:/.test(host);

/** Whether the store site asks the host for its sync file. */
const syncs = async (host: string) => {
  let asked = false;
  await fetchAppStoreSync({
    url: `https://${host}/app-store-sync.json`,
    fetchImpl: async () => {
      asked = true;
      return new Response("{}");
    },
  });
  return asked;
};

/** Whether the phone would load an eSIM profile from the host when somebody had reviewed that very host. */
const loads = (host: string) => validateSmdpHostPolicy(host, [{ ...CUTTLEFISH_TEST_SMDP_POLICY, fqdn: host }]).ok;

for (const host of [...hosts.private, ...hosts.translated]) {
  test(`never goes to ${host}`, async () => {
    assert.equal(isPrivateOrLoopbackHost(host), true);
    assert.equal(await syncs(host), false);
    assert.equal(loads(host), false);
  });
}

for (const host of hosts.public) {
  test(`still goes to ${host}`, async () => {
    assert.equal(isPrivateOrLoopbackHost(host), false);
    // The store site takes no IPv6 address, and an eSIM server is named, never an address.
    assert.equal(await syncs(host), !host.includes(":"));
    assert.equal(loads(host), isName(host));
  });
}
