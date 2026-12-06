import type { Client } from "@osdk/client";
import { OsdkProvider, useOsdkAction } from "@osdk/react";
import { OsdkThemeProvider, useOsdkTheme } from "@osdk/react-components/experimental/theme";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { createReviewItem } from "./ontology/ontology/actions/createReviewItem";

function Review({ actorKind }: { actorKind: "human" | "ai-agent" }) {
  const { theme, resolvedTheme, setTheme } = useOsdkTheme();
  const { validateAction, applyAction } = useOsdkAction(createReviewItem);
  const summaryId = useId();
  const headingId = useId();
  const errorId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [summary, setSummary] = useState("");
  const [confirmedValue, setConfirmedValue] = useState("");
  const [error, setError] = useState("");
  const [optimistic, setOptimistic] = useState("");
  const [committed, setCommitted] = useState("未記録");
  const [busy, setBusy] = useState(false);
  const approved = useRef<createReviewItem.Params>();

  function fail(message: string) {
    setError(message);
    input.current?.focus();
  }

  async function preview() {
    if (pending.current || dialog.current?.open) return;
    setError("");
    const params = { summary: summary.trim(), actorKind };
    if (!params.summary) {
      fail("評価サマリーを入力してください。");
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      const validation = await validateAction(params);
      if (validation?.result !== "VALID") {
        fail("事前検証に失敗しました。");
        return;
      }
      approved.current = params;
      setConfirmedValue(params.summary);
      dialog.current?.showModal();
      cancel.current?.focus();
    } catch {
      fail("事前検証に失敗しました。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function onSummaryKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;

    event.preventDefault();
    void preview();
  }

  async function confirm() {
    const params = approved.current;
    if (pending.current || !dialog.current?.open || !params?.summary) return;
    pending.current = true;
    approved.current = undefined;
    dialog.current.close();
    setBusy(true);
    setOptimistic(params.summary);
    try {
      await applyAction(params);
      setCommitted(params.summary);
    } catch {
      fail("記録に失敗しました。入力を確認してください。");
    } finally {
      setOptimistic("");
      setBusy(false);
      pending.current = false;
    }
  }

  return (
    <main id="main-content" className="qa-main" tabIndex={-1}>
      <h1>OSDK React QA</h1>
      <label htmlFor="qa-theme">配色</label>
      <select
        id="qa-theme"
        className="qa-control"
        value={theme}
        data-resolved={resolvedTheme}
        onChange={({ currentTarget }) => {
          const value = currentTarget.value;
          if (value === "light" || value === "dark" || value === "system") setTheme(value);
        }}
      >
        <option value="system">システム</option>
        <option value="light">ライト</option>
        <option value="dark">ダーク</option>
      </select>
      <h2>レビューを記録</h2>
      {error && <p id={errorId} role="alert">{error}</p>}
      <label htmlFor={summaryId}>評価サマリー</label>
      <input
        id={summaryId}
        ref={input}
        className="qa-control"
        value={summary}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => setSummary(event.target.value)}
        onKeyDown={onSummaryKeyDown}
      />
      <button type="button" className="qa-control qa-primary" aria-disabled={busy} onClick={() => void preview()}>
        事前検証
      </button>
      <p role="status">{optimistic ? `記録中: ${optimistic}` : committed}</p>
      <dialog
        ref={dialog}
        className="qa-dialog"
        aria-labelledby={headingId}
        onClose={() => {
          if (!dialog.current?.open) approved.current = undefined;
        }}
      >
        <h1 id={headingId}>記録を確認</h1>
        <p>{confirmedValue}</p>
        <div className="qa-actions">
          <button type="button" className="qa-control" ref={cancel} onClick={() => dialog.current?.close()}>
            キャンセル
          </button>
          <button type="button" className="qa-control qa-primary" onClick={() => void confirm()}>
            実行を確定
          </button>
        </div>
      </dialog>
    </main>
  );
}

export function QaFixture({
  client,
  actorKind = "human",
}: {
  client: Client;
  actorKind?: "human" | "ai-agent";
}) {
  return (
    <OsdkProvider client={client}>
      <OsdkThemeProvider defaultTheme="system">
        <a className="qa-control qa-skip" href="#main-content">メインコンテンツへ移動</a>
        <Review actorKind={actorKind} />
      </OsdkThemeProvider>
    </OsdkProvider>
  );
}
