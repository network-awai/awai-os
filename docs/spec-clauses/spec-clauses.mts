// Sentences of the specs that a program can check, each with the place in the code it speaks about (KOTOBA-1131).
// spec-clauses.test.mts fails when the sentence or the code changes alone. `has` and `lacks` are literal text.
export interface SpecClause {
  readonly id: string;
  /** The file with the sentence, and the sentence as it stands there. */
  readonly spec: string;
  readonly says: string;
  readonly code: readonly { readonly path: string; readonly has?: readonly string[]; readonly lacks?: readonly string[] }[];
}

const OSDK = "android/desktop/pc-ab-device/osdk";
const SHARED = "android/shared/src/network/awai/platform";

export const SPEC_CLAUSES: readonly SpecClause[] = [
  {
    id: "kvm-later-moves", spec: `${OSDK}/kvm-playbooks.json`,
    says: "The first move of a playbook starts from a park in the top-left corner; each later move starts from where the previous one ended.",
    code: [{ path: `${OSDK}/kvm.mts`, has: ["move before park", "cur.push(...moves(x, y, s.x, s.y)); x = s.x; y = s.y;"] }],
  },
  {
    id: "coverage-skips-trivial-lines", spec: `${OSDK}/osdk-coverage.mts`,
    says: "is not counted, also when another command follows on the same line (`cd DIR && node X`).",
    code: [{ path: `${OSDK}/osdk-coverage.mts`, has: ["if (!w || TRIVIAL.has(w)) { if", "if (w && !TRIVIAL.has(w)) out.push("] }],
  },
  {
    id: "coverage-workdir-is-for-ci-steps", spec: `${OSDK}/osdk-coverage.mts`,
    says: "For a ci-step it is enough that its workdir is the osdk directory.",
    code: [{ path: `${OSDK}/osdk-coverage.mts`, has: ["if (inOsdk && !c.doc) return true;"] }],
  },
  {
    id: "derived-source-other-files", spec: `${OSDK}/derived-source-decision.mts`,
    says: "derived-source.mts also accepts another file when a changed input",
    code: [{ path: `${OSDK}/derived-source.mts`, has: [": shownBy.has(x.path) && only(SAME);"] }],
  },
  {
    id: "design-own-dialogs", spec: "docs/design/awai-design-system.md",
    says: "Home keeps one approval for a conversation, and the Store keeps the approval for automatic updates for up to 90 days.",
    code: [
      { path: "android/home/src/network/awai/home/SessionBridge.java", has: ['.setPositiveButton("この会話で任せる"'] },
      { path: `${SHARED}/UpdatePolicy.java`, has: ["MAX_APPROVAL_SECONDS = 90L * 24 * 60 * 60"] },
    ],
  },
  {
    id: "design-caption-size", spec: "docs/design/awai-design-system.md",
    says: "Not yet so in `@awai/ui`, where `.awai-caption` is 14",
    code: [{ path: "packages/awai-ui/src/awai/ui.css", has: [".awai-caption{font-size:.875rem}"] }],
  },
  {
    id: "setup-no-dissolve", spec: "docs/otehon/pc-setup-4072.md",
    says: "The 180 ms dissolve between stages is not built yet, on mobile or PC",
    code: [
      { path: "android/client/setup.css", has: [".setup-context.welcome { animation:kf_241_5_opacity_0 2s linear 1; }"], lacks: ["180ms", ".18s", "transition"] },
      { path: "android/client/setup.js", lacks: ["startViewTransition", ".animate("] },
    ],
  },
];
