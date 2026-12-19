/**
 * Thin React adapter over the pure CLJC component contract.
 *
 * The CLJC source remains the presentation authority. These wrappers reproduce
 * its class names, ARIA attributes, state precedence and text-only rendering in
 * JSX. No component parses strings as HTML.
 */

const LOCAL_ICON = /^[A-Za-z0-9._/-]+$/;
const FRAGMENT_HREF = /^#[A-Za-z][A-Za-z0-9_-]*$/;
const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const BUTTON_VARIANTS = new Set(["primary", "tonal", "text"]);

function classes(...values) {
  return values.filter((value) => typeof value === "string" && value.trim()).join(" ");
}

function assertLocalIcon(path) {
  if (path === undefined || path === null) return;
  if (typeof path !== "string" || !LOCAL_ICON.test(path) || path.startsWith("//")) {
    throw new Error("icon requires a bundled local path");
  }
}

function assertText(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required`);
}

/**
 * Adapt a native DOM subtree without replacing controls or their listeners.
 * Mirrors `bind_native` in `src/awai/native.cljs`.
 */
export function bindNative(root, options = {}) {
  if (!root || typeof root.querySelectorAll !== "function") {
    throw new TypeError("bindNative requires a DOM root");
  }
  const selector = options.buttons ?? "button";
  const tonal = options.tonal ?? ".tonal,.secondary";
  const text = options.text ?? ".text-button";
  const skip = options.skip ?? ".kotoba-client-consent";

  const decorate = () => {
    for (const button of root.querySelectorAll(selector)) {
      if (skip && typeof button.closest === "function" && button.closest(skip)) continue;
      button.classList.add("awai-button");
      const isTonal = typeof button.matches === "function" && button.matches(tonal);
      const isText = typeof button.matches === "function" && button.matches(text);
      button.classList.toggle("awai-button--tonal", isTonal);
      button.classList.toggle("awai-button--text", isText);
      button.classList.toggle("awai-button--primary", !isTonal && !isText);
    }
  };

  root.classList.add("awai-ui", "awai-native-host");
  decorate();
  const observer = new MutationObserver(decorate);
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}

export const bind_native = bindNative;

export function Button({ children, label, variant = "primary", disabled = false, busy = false, destructive = false, type, className, ...rest }) {
  if (!BUTTON_VARIANTS.has(variant)) throw new Error("unknown button variant");
  const content = children ?? label;
  return (
    <button
      {...rest}
      type={type ?? "button"}
      className={classes("awai-button", `awai-button--${variant}`, className)}
      disabled={Boolean(disabled || busy)}
      aria-busy={busy ? "true" : undefined}
      data-destructive={destructive ? "true" : undefined}
    >
      {content}
    </button>
  );
}

export function Heading({ level, children, className }) {
  const numeric = Number(level);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 6) throw new Error("heading level");
  const Tag = `h${numeric}`;
  return <Tag className={classes("awai-heading", className)}>{children}</Tag>;
}

export function Card({ children, className }) {
  return <section className={classes("awai-card", className)}>{children}</section>;
}

export function Stack({ children, className }) {
  return <div className={classes("awai-stack", className)}>{children}</div>;
}

export function Container({ children, className }) {
  return <div className={classes("awai-ui", "awai-container", className)}>{children}</div>;
}

export function SearchField({ id, label, value, placeholder, onInput, onInputChange, onCompositionEnd, onCompositionEndChange, disabled, error, iconSrc, icon_src, className }) {
  assertText(id, "search id");
  assertText(label, "search label");
  const icon = iconSrc ?? icon_src;
  assertLocalIcon(icon);
  const inputHandler = onInput ?? onInputChange;
  const compositionHandler = onCompositionEnd ?? onCompositionEndChange;
  return (
    <div className={classes("awai-field", className)}>
      <label htmlFor={id} className="awai-sr-only">{label}</label>
      <div className="awai-search" data-invalid={error ? "true" : undefined}>
        {icon ? <img src={icon} alt="" width="24" height="24" className="awai-icon" /> : null}
        <input
          id={id}
          type="search"
          value={value ?? ""}
          placeholder={placeholder ?? label}
          disabled={Boolean(disabled)}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={inputHandler}
          onCompositionEnd={compositionHandler}
        />
      </div>
      {error ? <p id={`${id}-error`} className="awai-error">{error}</p> : null}
    </div>
  );
}

export const Search_field = SearchField;
export const search_field = SearchField;

export function Field({ id, label, hint, error, control, children, className }) {
  assertText(id, "field id");
  assertText(label, "field label");
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  let body = children ?? control;
  if (typeof body === "function") body = body({ id, "aria-invalid": error ? "true" : undefined, "aria-describedby": describedBy });
  return (
    <div className={classes("awai-field", className)}>
      <label htmlFor={id}>{label}</label>
      {body}
      {hint ? <p id={`${id}-hint`} className="awai-muted awai-caption">{hint}</p> : null}
      {error ? <p id={`${id}-error`} className="awai-error">{error}</p> : null}
    </div>
  );
}

export function Navigation({ label, items, current, className }) {
  return (
    <nav className={classes("awai-navigation", className)} aria-label={label}>
      <ul>
        {(items ?? []).map((item) => {
          if (typeof item.href !== "string" || !FRAGMENT_HREF.test(item.href)) {
            throw new Error("navigation requires local fragment");
          }
          const icon = item.iconSrc ?? item.icon_src;
          assertLocalIcon(icon);
          return (
            <li key={item.id ?? item.href}>
              <a href={item.href} aria-current={item.id === current ? "page" : undefined}>
                <span className="awai-nav-indicator" aria-hidden="true">
                  {icon ? <img src={icon} width="24" height="24" alt="" className="awai-icon" /> : <span className="awai-nav-mark" />}
                </span>
                <span>{item.label}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function Disclosure({ label, children, className }) {
  return (
    <details className={classes("awai-disclosure", className)}>
      <summary>{label}</summary>
      {children}
    </details>
  );
}

export function Status({ children, text, role = "status", live = "polite", atomic = "true", className, ...rest }) {
  return (
    <p
      {...rest}
      className={classes("awai-status", className)}
      role={role}
      aria-live={live}
      aria-atomic={atomic}
    >
      {children ?? text}
    </p>
  );
}

export default {
  bindNative,
  bind_native,
  Button,
  Heading,
  Card,
  Stack,
  Container,
  SearchField,
  search_field,
  Field,
  Navigation,
  Disclosure,
  Status,
};
