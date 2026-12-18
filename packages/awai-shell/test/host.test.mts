import assert from "node:assert/strict";
import { test } from "node:test";
import { API, WORKTREES_READ, createHost, createWorktreesHost } from "../host.js";

function fixture() {
  const m = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  return {
    storage: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => {
        m.set(k, v);
      },
    },
    locks: {
      request: <T,>(_: string, f: () => Promise<T> | T): Promise<T> => {
        const p = queue.then(f);
        queue = p.catch(() => {});
        return p;
      },
    },
    m,
  };
}

test("revision conflicts prevent concurrent overwrite and survive recreation", async () => {
  const f = fixture();
  const h = createHost({ appId: "network.itonami.yotei", ...f });
  const r = await Promise.allSettled([
    h.write({ expectedRevision: 0, data: [1] }),
    h.write({ expectedRevision: 0, data: [2] }),
  ]);
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  const rejected = r.find((x): x is PromiseRejectedResult => x.status === "rejected");
  assert.equal((rejected?.reason as { code?: string })?.code, "state-conflict");
  assert.deepEqual(await createHost({ appId: "network.itonami.yotei", ...f }).read(), {
    schema: API,
    revision: 1,
    data: [1],
  });
});

test("corrupt state, oversized data, unsafe identity and unavailable locks fail closed", async () => {
  const f = fixture();
  const h = createHost({ appId: "network.itonami.yotei", ...f });
  f.m.set(API + ":network.itonami.yotei", "broken");
  await assert.rejects(h.write({ expectedRevision: 0, data: [] }), { code: "unreadable-state" });
  assert.equal(f.m.get(API + ":network.itonami.yotei"), "broken");
  await assert.rejects(h.write({ expectedRevision: 0, data: "x".repeat(131073) }), {
    code: "data-too-large",
  });
  assert.throws(() => createHost({ appId: "../other", ...f }), { code: "invalid-app-id" });
  await assert.rejects(
    createHost({ appId: "a.b", storage: f.storage, locks: {} }).write({
      expectedRevision: 0,
      data: [],
    }),
    { code: "atomic-write-unavailable" },
  );
});

test("apps are isolated and unsupported operations never invoke the host", async () => {
  const f = fixture();
  let calls = 0;
  const h = createHost({ appId: "a.b", ...f, native: { invoke: () => calls++ } });
  await h.write({ expectedRevision: 0, data: [] });
  assert.equal((await createHost({ appId: "a.c", ...f }).read()).revision, 0);
  await assert.rejects(h.perform({ op: "shell.exec" }), { code: "unsupported-operation" });
  assert.equal(calls, 0);
  assert.equal(h.info().capabilities.install, false);
});

test("detected native host must match protocol and explicitly advertise projection", async () => {
  const f = fixture();
  const calls: Array<[string, unknown]> = [];
  const h = createHost({
    appId: "a.b",
    ...f,
    native: {
      invoke: async (cmd: string, args: unknown) => {
        calls.push([cmd, args]);
        return cmd === "awai_host_info" ? { schema: API, agendaProjection: true } : [];
      },
    },
  });
  assert.equal(h.info().capabilities.agendaProjection, false);
  await h.initialize();
  assert.equal(h.info().capabilities.agendaProjection, true);
  await h.projectAgenda([]);
  assert.equal(calls[1]?.[0], "awai_project_agenda");
  await assert.rejects(
    createHost({ appId: "a.b", ...f, native: { invoke: async () => ({ schema: "future" }) } }).initialize(),
    { code: "host-version-mismatch" },
  );
});

const page = {
  worktrees: [
    { worktreeId: "synthetic", path: "/fixture", branch: null, headSha: null, active: true },
  ],
  hasMore: false,
};

function worktreesFixture(
  confirm: (signal: AbortSignal) => Promise<boolean> = async () => true,
  query: () => Promise<typeof page> = async () => page,
) {
  const counts = { consent: 0, webviewEntries: 0, ipc: 0, queries: 0 };
  const candidate = {
    descriptorSha256: "a".repeat(64),
    runtimeSha256: "b".repeat(64),
    adapterSha256: "c".repeat(64),
  };
  const registration = {
    candidate,
    descriptor: { sha256: candidate.descriptorSha256, worktrees: { ...WORKTREES_READ } },
    runtime: { sha256: candidate.runtimeSha256, worktrees: { ...WORKTREES_READ } },
    adapter: {
      sha256: candidate.adapterSha256,
      binding: WORKTREES_READ.binding,
      async readWorktrees(...args: unknown[]) {
        assert.deepEqual(args, []);
        counts.ipc++;
        counts.queries++;
        return query();
      },
    },
  };
  const trusted = createWorktreesHost({
    confirmEachOperation(
      details: { operation: string; binding: string; consent: string; frequency: string },
      signal: AbortSignal,
    ) {
      counts.consent++;
      assert.equal(details.operation, WORKTREES_READ.operation);
      assert.equal(details.binding, WORKTREES_READ.binding);
      assert.equal(details.consent, "each-operation");
      assert.equal(details.frequency, "one-time");
      return confirm(signal);
    },
  });
  const native = {
    async invoke(command: string) {
      assert.equal(command, "yataverse_list_worktrees");
      counts.webviewEntries++;
      throw new Error("synthetic WebView ACL rejection");
    },
  };
  const host = (worktreesMount: unknown = trusted.mount(registration)) =>
    createHost({
      appId: "network.itonami.app",
      storage: null,
      native,
      worktreesMount,
    });
  return { counts, host, native, registration, trusted };
}

test("one approved no-argument read dispatches one IPC and one query; the next read requires fresh consent", async () => {
  let approve!: (value: boolean) => void;
  const { counts, host } = worktreesFixture(
    () =>
      new Promise<boolean>((resolve) => {
        approve = resolve;
      }),
  );
  const app = host();
  assert.equal(app.info().capabilities.worktreesRead, true);
  const read = app.readWorktrees();
  await assert.rejects(app.readWorktrees(), { code: "worktrees-busy" });
  approve(true);
  assert.deepEqual(await read, page);
  const next = app.readWorktrees();
  approve(false);
  await assert.rejects(next, { code: "worktrees-consent-denied" });
  assert.deepEqual(counts, { consent: 2, webviewEntries: 0, ipc: 1, queries: 1 });
});

test("the slot stays occupied during dispatch and an ended mount cannot receive the result", async () => {
  let completeQuery!: (value: typeof page) => void;
  const { counts, host, trusted } = worktreesFixture(
    undefined,
    () =>
      new Promise<typeof page>((resolve) => {
        completeQuery = resolve;
      }),
  );
  const app = host();
  const read = app.readWorktrees();
  await assert.rejects(app.readWorktrees(), { code: "worktrees-busy" });
  assert.equal(counts.ipc, 1);
  trusted.close();
  const next = host();
  await assert.rejects(next.readWorktrees(), { code: "worktrees-busy" });
  completeQuery(page);
  await assert.rejects(read, { code: "worktrees-consent-cancelled" });
  assert.equal(counts.queries, 1);
});

test("undeclared, mismatched, unsupported or forged mounts fail before consent", async () => {
  const { counts, host, registration, trusted } = worktreesFixture();
  const { descriptor, runtime, adapter } = registration;
  for (const overrides of [
    { descriptor: undefined },
    { descriptor: { ...descriptor, worktrees: { ...WORKTREES_READ, endpoint: "other" } } },
    { runtime: { ...runtime, worktrees: undefined } },
    { runtime: { ...runtime, sha256: "d".repeat(64) } },
    { adapter: undefined },
    { adapter: { ...adapter, sha256: "e".repeat(64) } },
    { adapter: { ...adapter, binding: "yataverse.worktrees.loopback.8788.v2" } },
  ]) {
    const app = host(trusted.mount({ ...registration, ...overrides }));
    assert.equal(app.info().capabilities.worktreesRead, false);
    await assert.rejects(app.readWorktrees(), { code: "unsupported-operation" });
  }
  for (const app of [
    host(null),
    host({ supportsRead: () => true, readWorktrees: adapter.readWorktrees }),
  ]) {
    assert.equal(app.info().capabilities.worktreesRead, false);
    await assert.rejects(app.readWorktrees(), { code: "unsupported-operation" });
  }
  await assert.rejects(host().readWorktrees({ approved: true }), {
    code: "invalid-worktrees-arguments",
  });
  assert.deepEqual(counts, { consent: 0, webviewEntries: 0, ipc: 0, queries: 0 });
});

test("closed or replaced sessions invalidate pending approval and the old mount", async () => {
  for (const replace of [false, true]) {
    let approve!: (value: boolean) => void;
    let consentSignal!: AbortSignal;
    const { counts, host, registration, trusted } = worktreesFixture(
      (signal) =>
        new Promise<boolean>((resolve) => {
          approve = resolve;
          consentSignal = signal;
        }),
    );
    const app = host();
    const read = app.readWorktrees();
    if (replace) {
      const runtimeSha256 = "d".repeat(64);
      const replacement = trusted.mount({
        ...registration,
        candidate: { ...registration.candidate, runtimeSha256 },
        runtime: { ...registration.runtime, sha256: runtimeSha256 },
      });
      assert.equal(replacement.supportsRead(), true);
    } else {
      trusted.close();
    }
    assert.equal(consentSignal.aborted, true);
    approve(true);
    await assert.rejects(read, { code: "worktrees-consent-cancelled" });
    assert.equal(app.info().capabilities.worktreesRead, false);
    await assert.rejects(app.readWorktrees(), { code: "unsupported-operation" });
    assert.deepEqual(counts, { consent: 1, webviewEntries: 0, ipc: 0, queries: 0 });
  }
});

test("a native failure is redacted and never retried", async () => {
  const { counts, host } = worktreesFixture(undefined, async () => {
    throw new Error("fixture-private-detail");
  });
  await assert.rejects(host().readWorktrees(), { message: "worktrees-read-unavailable" });
  assert.deepEqual(counts, { consent: 1, webviewEntries: 0, ipc: 1, queries: 1 });
});

test("an approval at the expiry boundary cannot dispatch", async (t) => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const { counts, host } = worktreesFixture(async () => {
    now += 30_000;
    return true;
  });
  await assert.rejects(host().readWorktrees(), { code: "worktrees-consent-expired" });
  assert.deepEqual(counts, { consent: 1, webviewEntries: 0, ipc: 0, queries: 0 });
});

test("the host has no direct WebView IPC route to the authorized reader", async () => {
  const { counts, host, native } = worktreesFixture();
  await assert.rejects(host().perform({ op: "yataverse_list_worktrees" }), {
    code: "unsupported-operation",
  });
  await assert.rejects(native.invoke("yataverse_list_worktrees"), /synthetic WebView ACL rejection/);
  assert.deepEqual(counts, { consent: 0, webviewEntries: 1, ipc: 0, queries: 0 });
});
