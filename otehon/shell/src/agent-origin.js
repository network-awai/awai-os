// The address of the Agent service. It belongs to the owner of a device, so the source has none: the build reads
// AWAI_AGENT_ORIGIN and writes it into the pages. Without it the address is .invalid, and the shell says so.
export const NO_AGENT_ORIGIN='https://agent.invalid:8443';
const given=globalThis.document?.querySelector?.('meta[name="awai-agent-origin"]')?.getAttribute('content')||globalThis.process?.env?.AWAI_AGENT_ORIGIN||NO_AGENT_ORIGIN;
if(!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/.test(given))throw Error('AWAI_AGENT_ORIGIN must be an https origin');
export const AGENT_ORIGIN=given;
