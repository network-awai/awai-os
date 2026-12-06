import assert from "node:assert/strict";
import type { Page } from "playwright-core";

export async function measurePage(
  page: Page,
  viewport: { width: number; height: number },
  colorScheme: "light" | "dark",
  enlarged: boolean,
  baselineTextSize: number,
) {
  const theme = page.getByRole("combobox", { name: "配色" });
  const skip = page.getByRole("link", { name: "メインコンテンツへ移動" });
  await theme.waitFor();
  assert.equal(await theme.inputValue(), "system");
  assert.equal(await theme.getAttribute("data-resolved"), colorScheme);
  await page.emulateMedia({ colorScheme: colorScheme === "dark" ? "light" : "dark" });
  await page.waitForFunction((original) =>
    document.querySelector("#qa-theme")?.getAttribute("data-resolved") !== original, colorScheme);

  await page.keyboard.press("Tab");
  assert(await skip.evaluate((node) => node === document.activeElement));
  const focus = await skip.evaluate((node) => {
    const style = getComputedStyle(node);
    return { width: style.outlineWidth, style: style.outlineStyle, offset: style.outlineOffset };
  });
  assert.deepEqual(focus, { width: "3px", style: "solid", offset: "2px" });
  await page.keyboard.press("Enter");
  assert(await page.getByRole("main").evaluate((node) => node === document.activeElement));

  for (const explicit of ["light", "dark"] as const) {
    await theme.selectOption(explicit);
    assert.equal(await theme.getAttribute("data-resolved"), explicit);
  }
  await theme.selectOption(colorScheme);
  const measured = await page.evaluate(async () => {
    const main = document.querySelector("main")!;
    const style = getComputedStyle(main);
    const luminance = (color: string) => {
      const [r, g, b] = color.match(/\d+(?:\.\d+)?/g)!.map((part) => {
        const channel = Number(part) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const body = getComputedStyle(document.body);
    const button = document.querySelector("main button")!;
    await Promise.allSettled(button.getAnimations().map((animation) => animation.finished));
    const ratio = (first: string, second: string) => {
      const a = luminance(first);
      const b = luminance(second);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const buttonStyle = getComputedStyle(button);
    return {
      width: document.documentElement.scrollWidth,
      height: innerHeight,
      isolation: getComputedStyle(document.querySelector("#root")!).isolation,
      surfaceToken: style.getPropertyValue("--osdk-surface-layer-primary").trim(),
      contrast: ratio(style.color, body.backgroundColor),
      actionContrast: ratio(buttonStyle.color, buttonStyle.backgroundColor),
      focusContrast: ratio(getComputedStyle(document.documentElement).getPropertyValue("--qa-focus")
        .trim().slice(1).match(/../g)!.map((hex) => parseInt(hex, 16)).join(","), body.backgroundColor),
      transition: buttonStyle.transitionDuration,
      coarse: matchMedia("(pointer: coarse)").matches,
      textSize: getComputedStyle(document.documentElement).fontSize,
      targets: Array.from(main.querySelectorAll("select, input, button:not(dialog button)"), (node) => {
        const { width, height } = node.getBoundingClientRect();
        return Math.min(width, height);
      }),
    };
  });
  assert.equal(measured.width, viewport.width);
  assert.equal(measured.height, viewport.height);
  assert.equal(measured.isolation, "isolate");
  assert.equal(measured.surfaceToken, colorScheme === "dark" ? "#11161c" : "#fff");
  assert.equal(measured.coarse, enlarged);
  assert.equal(parseFloat(measured.textSize), enlarged ? baselineTextSize * 2 : baselineTextSize);
  assert.equal(measured.transition, enlarged ? "0s" : "0.12s");
  assert(measured.contrast >= 4.5 && measured.actionContrast >= 4.5, JSON.stringify(measured));
  assert(measured.focusContrast >= 3, JSON.stringify(measured));
  const targetFloor = enlarged ? 48 : 44;
  const minTarget = Math.min(...measured.targets);
  assert(minTarget >= targetFloor, JSON.stringify(measured));

  const audit = () => page.evaluate(async () => {
    const axe = (window as unknown as { axe: typeof import("axe-core") }).axe;
    const result = await axe.run({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } });
    return result.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target }) => target) }));
  });
  assert.deepEqual(await audit(), []);
  await page.getByRole("textbox").fill("長い評価サマリーです。".repeat(18));
  await page.getByRole("button", { name: "事前検証" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  assert(await dialog.evaluate((node) => node.matches(":modal")));
  assert.deepEqual(await audit(), []);
  assert.equal(await dialog.evaluate((node) => node.scrollWidth), await dialog.evaluate((node) => node.clientWidth));
  for (const button of await dialog.getByRole("button").all()) {
    await button.scrollIntoViewIfNeeded();
    const box = (await button.boundingBox())!;
    assert(box.height >= targetFloor && box.width >= targetFloor);
    assert(box.x >= 0 && box.x + box.width <= viewport.width);
    assert(box.y >= 0 && box.y + box.height <= viewport.height);
  }
  await page.keyboard.press("Escape");
  assert(!(await dialog.isVisible()));
  return { ...measured, minTarget, focus, axeViolations: 0 };
}

export async function verifyReview(page: Page) {
  const input = page.getByRole("textbox");
  const preview = page.getByRole("button", { name: "事前検証" });
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "実行を確定" });
  const status = page.getByRole("status");
  assert.equal(await status.textContent(), "未記録");
  await input.fill("確認前");
  await preview.click();
  await dialog.waitFor();
  assert.equal(await dialog.evaluate(() => document.activeElement?.textContent?.trim()), "キャンセル");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(await preview.evaluate((node) => node === document.activeElement));
  assert.equal(await status.textContent(), "未記録");

  await input.fill("確認済み");
  await preview.click();
  await confirm.click();
  await status.filter({ hasText: /^確認済み$/ }).waitFor();

  await input.fill("適用失敗");
  await preview.click();
  await confirm.click();
  await page.getByRole("alert").filter({ hasText: "記録に失敗" }).waitFor();
  assert.equal(await status.textContent(), "確認済み");
  assert(await input.evaluate((node) => node === document.activeElement));
}
