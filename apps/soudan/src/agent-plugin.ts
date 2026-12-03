import { createSoudanSdkStore } from "./sdk-store.ts";

const tools = Object.freeze([
  "soudan.draft.update", "soudan.timeline.add", "soudan.timeline.remove",
  "soudan.evidence.add", "soudan.evidence.attach-hash", "soudan.recipient.set",
  "soudan.memo.assemble", "soudan.draft.delete", "soudan.inference.organize",
]);

// The host installs this handler only in the app scope. It always acts as an agent.
export function createSoudanAgentPlugin(store: ReturnType<typeof createSoudanSdkStore>) {
  return Object.freeze({
    tools,
    async invoke(name: string, args: Record<string, unknown> = {}) {
      if (!tools.includes(name)) return { ok: false, error: "agent-operation-not-allowed" };
      return store.execute(name, args, { actor: { kind: "agent" } });
    },
  });
}
