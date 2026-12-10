// Ownership graph for build-host disk (awai-ownership), AWAI-4350.
//
// Every DiskConsumer (disk-ontology.mts) is traced to the agent and session that created it, the sessions that
// touched it, the Orca worktree and Linear issue it belongs to, and that issue's pull requests and branches.
// ownership.mts collects it read-only: path strings and metadata from session transcripts (never message text),
// `orca worktree list`, Linear issue states and `gh` pull requests.
//
// Self-contained: only @osdk/maker is imported.
import { defineCreateObjectAction, defineLink, defineObject } from "@osdk/maker";

const string = { type: "string" } as const;
const timestamp = { type: "timestamp" } as const;
const integer = { type: "integer" } as const;
const long = { type: "long" } as const;

/** held: a rule keeps it. release-candidate: everything says it is finished; its owner session must release it. */
export const OWNERSHIP_VERDICTS = ["held", "release-candidate", "unknown"] as const;

export const agent = defineObject({
  apiName: "Agent",
  displayName: "Agent",
  pluralDisplayName: "Agents",
  description: "A kind of worker that runs sessions: claude-code, codex, an Orca bot (orca-bot:<name>) or a workspace agent (wt:<name>).",
  primaryKeyPropertyApiName: "agentId",
  titlePropertyApiName: "agentId",
  properties: { agentId: string, family: string, sessions: integer },
});

export const agentSession = defineObject({
  apiName: "AgentSession",
  displayName: "Agent Session",
  pluralDisplayName: "Agent Sessions",
  description: "One Claude Code session or Codex rollout, identified by its transcript id. Only metadata is kept.",
  primaryKeyPropertyApiName: "sessionId",
  titlePropertyApiName: "sessionId",
  properties: {
    sessionId: string,
    agentId: string,
    /** The Claude Code project directory or the Codex rollout folder the transcript lives in. */
    project: string,
    startedAt: timestamp,
    lastActiveAt: timestamp,
  },
});

export const orcaWorktree = defineObject({
  apiName: "OrcaWorktree",
  displayName: "Orca Worktree",
  pluralDisplayName: "Orca Worktrees",
  description: "An Orca-managed worktree (a worker's workspace), with the issue and PR Orca linked to it.",
  primaryKeyPropertyApiName: "worktreeId",
  titlePropertyApiName: "path",
  properties: {
    worktreeId: string,
    path: string,
    hostId: string,
    branch: string,
    head: string,
    linkedLinearIssue: string,
    linkedPr: string,
    workspaceStatus: string,
    lastActivityAt: timestamp,
    archived: string,
  },
});

export const linearIssue = defineObject({
  apiName: "LinearIssue",
  displayName: "Linear Issue",
  pluralDisplayName: "Linear Issues",
  description: "A Linear issue a workspace belongs to, with its state when measured.",
  primaryKeyPropertyApiName: "issueKey",
  titlePropertyApiName: "issueKey",
  properties: { issueKey: string, title: string, state: string, stateType: string, updatedAt: timestamp },
});

export const pullRequest = defineObject({
  apiName: "PullRequest",
  displayName: "Pull Request",
  pluralDisplayName: "Pull Requests",
  description: "A GitHub pull request that names an issue (owner/repo#number).",
  primaryKeyPropertyApiName: "prId",
  titlePropertyApiName: "prId",
  properties: { prId: string, issueKey: string, repository: string, number: integer, state: string, headRefName: string, url: string },
});

export const gitBranch = defineObject({
  apiName: "GitBranch",
  displayName: "Git Branch",
  pluralDisplayName: "Git Branches",
  description: "The head branch of a pull request.",
  primaryKeyPropertyApiName: "branchId",
  titlePropertyApiName: "name",
  properties: { branchId: string, repository: string, name: string, prId: string },
});

export const workspaceOwnership = defineObject({
  apiName: "WorkspaceOwnership",
  displayName: "Workspace Ownership",
  pluralDisplayName: "Workspace Ownerships",
  description: "Who owns one DiskConsumer and what keeps it, traced from sessions, Orca, Linear and GitHub.",
  primaryKeyPropertyApiName: "consumerId",
  titlePropertyApiName: "path",
  properties: {
    consumerId: string,
    path: string,
    bytes: long,
    ownerAgentId: string,
    ownerSessionId: string,
    /** How the owner was found, for example "earliest claude-code session mentioning the path". */
    ownerBasis: string,
    issueKey: string,
    touchedBySessions: integer,
    lastActiveAt: timestamp,
    openPrs: integer,
    verdict: string,
    reason: string,
    measuredAt: timestamp,
  },
});

function manyToOne(apiName: string, one: ReturnType<typeof defineObject>, many: ReturnType<typeof defineObject>, fk: string, names: [string, string]) {
  return defineLink({
    apiName,
    one: { object: one, metadata: { apiName: names[0], displayName: names[0], pluralDisplayName: names[0], visibility: "NORMAL" } },
    toMany: { object: many, metadata: { apiName: names[1], displayName: names[1], pluralDisplayName: names[1], visibility: "NORMAL" } },
    manyForeignKeyProperty: fk,
  } as never);
}

export const agentSessions = manyToOne("agent-sessions", agent, agentSession, "agentId", ["agent", "sessions"]);
export const sessionOwnedWorkspaces = manyToOne("session-owned-workspaces", agentSession, workspaceOwnership, "ownerSessionId", ["ownerSession", "ownedWorkspaces"]);
export const issueWorkspaces = manyToOne("issue-workspaces", linearIssue, workspaceOwnership, "issueKey", ["issue", "workspaces"]);
export const issuePullRequests = manyToOne("issue-pull-requests", linearIssue, pullRequest, "issueKey", ["issue", "pullRequests"]);
export const pullRequestBranches = manyToOne("pull-request-branches", pullRequest, gitBranch, "prId", ["pullRequest", "branches"]);
export const issueOrcaWorktrees = manyToOne("issue-orca-worktrees", linearIssue, orcaWorktree, "linkedLinearIssue", ["issue", "orcaWorktrees"]);

const record = (objectType: ReturnType<typeof defineObject>, apiName: string, displayName: string, description: string) =>
  defineCreateObjectAction({ objectType, apiName, displayName, description, primaryKeyOption: "userInput" });

export const recordAgent = record(agent, "record-agent", "Record Agent", "Record an agent kind seen in the transcripts or Orca.");
export const recordAgentSession = record(agentSession, "record-agent-session", "Record Agent Session", "Record one session's metadata (no message text).");
export const recordOrcaWorktree = record(orcaWorktree, "record-orca-worktree", "Record Orca Worktree", "Record one Orca-managed worktree.");
export const recordLinearIssue = record(linearIssue, "record-linear-issue", "Record Linear Issue", "Record an issue's state when measured.");
export const recordPullRequest = record(pullRequest, "record-pull-request", "Record Pull Request", "Record a pull request that names an issue.");
export const recordGitBranch = record(gitBranch, "record-git-branch", "Record Git Branch", "Record a pull request's head branch.");
export const recordWorkspaceOwnership = record(workspaceOwnership, "record-workspace-ownership", "Record Workspace Ownership", "Record who owns a disk consumer and what keeps it. Recording never removes anything.");
