import { useId, type ReactNode } from "react";

/** Honest state vocabulary shared by Awai and Itonami screens (design rule 4). */
export const awaiStateKinds = ["loading", "empty", "error", "denied", "unavailable", "stale", "unknown"] as const;
export type AwaiStateKind = (typeof awaiStateKinds)[number];

export interface StateNoticeProps {
  readonly state: AwaiStateKind;
  /** Short visible state word from the caller's dictionary, e.g. "読み込み中" or "Denied". */
  readonly stateLabel: string;
  readonly title: string;
  readonly body?: ReactNode;
  /** e.g. "Last fetched 10:42. Does not refresh automatically." */
  readonly meta?: ReactNode;
  readonly action?: { readonly label: string; readonly onPress: () => void };
}

/**
 * A state panel that never relies on color alone: every state shows a word,
 * a distinct mark shape and a title. Errors are announced as alerts; other
 * states are polite status updates. All copy is caller-supplied for localization.
 */
export function StateNotice({ state, stateLabel, title, body, meta, action }: StateNoticeProps) {
  const titleId = useId();
  const urgent = state === "error" || state === "denied";
  return (
    <section
      className="awai-sb-state"
      data-state={state}
      role={urgent ? "alert" : "status"}
      aria-labelledby={titleId}
      aria-busy={state === "loading" ? true : undefined}
    >
      <span className="awai-sb-state__mark" aria-hidden="true" />
      <div className="awai-sb-state__content">
        <span className="awai-sb-state__label">{stateLabel}</span>
        <h2 className="awai-sb-state__title" id={titleId}>{title}</h2>
        {body ? <p className="awai-sb-state__body">{body}</p> : null}
        {meta ? <p className="awai-sb-state__meta">{meta}</p> : null}
      </div>
      {action ? (
        <button type="button" className="awai-sb-button awai-sb-state__action" onClick={action.onPress}>
          {action.label}
        </button>
      ) : null}
    </section>
  );
}

export interface DemoChipProps {
  /** e.g. "Fixture data", "devnet", "デモ". Required: the chip must say what it is. */
  readonly label: string;
}

/** Marks synthetic, demo or devnet content so it is never mistaken for production (rule 8). */
export function DemoChip({ label }: DemoChipProps) {
  return <span className="awai-sb-chip" data-tone="demo">{label}</span>;
}
