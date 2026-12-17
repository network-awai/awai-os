import type { Meta, StoryObj } from "@storybook/react-vite";
import { awaiColorRoles, awaiColors, awaiHiruOverrides, awaiMarketColors, awaiRadius, awaiSpace, awaiType, contrastRatio, type AwaiColorScheme } from "../src/tokens.ts";

const meta = { title: "Foundations/Tokens", parameters: { layout: "padded" } } satisfies Meta;
export default meta;
type Story = StoryObj;

const ratio = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });

function Swatches({ scheme }: { scheme: AwaiColorScheme }) {
  const colors = awaiColors[scheme];
  return (
    <table style={{ borderCollapse: "collapse" }}>
      <caption style={{ textAlign: "start", fontWeight: 500, paddingBlockEnd: 8 }}>{scheme === "light" ? "Light" : "Dark"} semantic colors</caption>
      <thead>
        <tr>
          <th scope="col" style={th}>Role</th>
          <th scope="col" style={th}>Swatch</th>
          <th scope="col" style={th}>Value</th>
          <th scope="col" style={{ ...th, textAlign: "end" }}>Contrast on background</th>
        </tr>
      </thead>
      <tbody>
        {awaiColorRoles.map((role) => (
          <tr key={role}>
            <th scope="row" style={td}><code>{role}</code></th>
            <td style={td}><span aria-hidden="true" style={{ display: "inline-block", inlineSize: 48, blockSize: 24, borderRadius: 8, border: "1px solid var(--awai-border)", background: colors[role] }} /></td>
            <td style={td}><code>{colors[role]}</code></td>
            <td style={{ ...td, textAlign: "end", fontVariantNumeric: "tabular-nums" }}>{ratio.format(contrastRatio(colors[role], colors.background))}:1</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const th = { textAlign: "start", padding: "8px 12px", borderBlockEnd: "1px solid var(--awai-border)", fontSize: "0.875rem" } as const;
const td = { padding: "8px 12px", borderBlockEnd: "1px solid var(--awai-border)", fontWeight: 400 } as const;

export const Colors: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 32 }}>
      <Swatches scheme="light" />
      <Swatches scheme="dark" />
      <p style={{ margin: 0 }}>
        Hiru overrides: {Object.entries(awaiHiruOverrides).map(([k, v]) => `${k} ${v}`).join(", ")}. Market up/down (light): {awaiMarketColors.light.up} ▲ 買い / {awaiMarketColors.light.down} ▼ 売り.
      </p>
    </div>
  ),
};

export const Spacing: Story = {
  render: () => (
    <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "8px 16px", margin: 0 }}>
      {Object.entries(awaiSpace).map(([name, px]) => (
        <div key={name} style={{ display: "contents" }}>
          <dt><code>space/{name}</code> {px}px</dt>
          <dd style={{ margin: 0 }}><span aria-hidden="true" style={{ display: "inline-block", blockSize: 16, inlineSize: px, background: "var(--awai-primary)" }} /></dd>
        </div>
      ))}
    </dl>
  ),
};

export const Radius: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
      {Object.entries(awaiRadius).map(([name, px]) => (
        <figure key={name} style={{ margin: 0, display: "grid", gap: 8, justifyItems: "center" }}>
          <span aria-hidden="true" style={{ inlineSize: 72, blockSize: 72, borderRadius: px, background: "var(--awai-container)", border: "1px solid var(--awai-border)" }} />
          <figcaption><code>{name}</code> {px}px</figcaption>
        </figure>
      ))}
    </div>
  ),
};

export const Typography: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 16 }}>
      {(["title", "heading", "body", "label", "caption"] as const).map((step) => {
        const t = awaiType[step];
        return (
          <p key={step} style={{ margin: 0, fontSize: t.size, lineHeight: t.lineHeight, fontWeight: t.weight }}>
            {step} {t.size}/{Math.round(t.size * t.lineHeight)} — 文字を読みやすく Text stays readable
          </p>
        );
      })}
    </div>
  ),
};
