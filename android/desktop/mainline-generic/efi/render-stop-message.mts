// Draws the picture the loader shows when it stops a PC that restarts again and again (AWAI-3612), and writes it as
// stop-message.h: runs of dark and light pixels, because firmware has no Japanese letters of its own.
//
//   node render-stop-message.mts <NotoSansJP-VariableFont_wght.ttf>     needs hb-view, hb-shape (HarfBuzz) and magick
//
// The font is the full Noto Sans JP of Google Fonts (OFL); the installer's copy holds only the installer's own letters.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const WIDTH = 760, HEIGHT = 440;
/** [text, font size, top of the line] */
export const LINES: Array<[string, number, number]> = [
  ["Awai OS を起動できませんでした", 32, 16],
  ["起動してもすぐに再起動することが続いたため、止めました。", 20, 78],
  ["この PC のシステムが壊れている可能性があります。保存したデータは消していません。", 18, 110],
  ["Enter キーを押すと、もう一度起動します。", 22, 158],
  ["この画面がまた出たら、Awai OS の入れ直しが必要です。", 18, 198],
  ["入れ直すと、この PC に保存したデータは消えます。", 18, 226],
  ["Awai OS could not start", 24, 284],
  ["It kept restarting soon after starting, so it was stopped. The system may be damaged. Your files were not erased.", 13, 324],
  ["Press Enter to start again.", 18, 352],
  ["If this screen comes back, Awai OS has to be installed again. That erases the files on this PC.", 13, 386],
];

/** Lengths of dark and light runs in turn, the first one dark. A run over 255 goes on after an empty run of the other kind. */
export function runs(light: readonly boolean[]): number[] {
  const out: number[] = [];
  let now = false, n = 0;
  const put = () => { for (; n > 255; n -= 255) out.push(255, 0); out.push(n); };
  for (const x of light) { if (x === now) { n++; continue; } put(); now = x; n = 1; }
  put();
  return out;
}
export function pixels(encoded: readonly number[]): boolean[] {
  return encoded.flatMap((n, i) => new Array<boolean>(n).fill(i % 2 === 1));
}
export const encodedIn = (header: string): number[] => [.../awai_stop_runs\[\] = \{([^}]*)\}/.exec(header)![1]!.matchAll(/\d+/g)].map(([n]) => Number(n));

export function header(encoded: readonly number[]): string {
  const rows: string[] = [];
  for (let i = 0; i < encoded.length; i += 32) rows.push(`    ${encoded.slice(i, i + 32).join(",")},`);
  return `/* SPDX-License-Identifier: Apache-2.0 */
/* Written by render-stop-message.mts; do not edit. Letters: Noto Sans JP (SIL Open Font License 1.1).
${LINES.map(([t]) => ` * ${t}`).join("\n")}
 */
#ifndef AWAI_STOP_MESSAGE_H
#define AWAI_STOP_MESSAGE_H

#include <stdint.h>

#define AWAI_STOP_WIDTH ${WIDTH}u
#define AWAI_STOP_HEIGHT ${HEIGHT}u
static const uint8_t awai_stop_runs[] = {
${rows.join("\n")}
};

#endif
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const font = process.argv[2] ?? "", dir = mkdtempSync(join(tmpdir(), "stop-message-"));
  const must = (argv: string[]): Buffer => { const r = spawnSync(argv[0]!, argv.slice(1), { maxBuffer: 1 << 24 }); if (r.status !== 0) throw new Error(`${argv[0]}: ${r.stderr}`); return r.stdout; };
  const lines = LINES.flatMap(([text, size, top], i) => {
    const glyphs = must(["hb-shape", "--no-positions", "--no-clusters", "--no-glyph-names", font, text]).toString().trim().slice(1, -1).split("|");
    if (glyphs.includes("0")) throw new Error(`the font lacks a letter of: ${text}`);
    const file = join(dir, `${i}.png`);
    must(["hb-view", "--variations=wght=500", `--font-size=${size}`, "--margin=0", "--background=000000", "--foreground=ffffff", "--output-format=png", `--output-file=${file}`, font, text]);
    if (Number(must(["magick", "identify", "-format", "%w", file])) > WIDTH - 48) throw new Error(`too wide: ${text}`);
    return [file, "-geometry", `+24+${top}`, "-composite"];
  });
  const picture = must(["magick", "-size", `${WIDTH}x${HEIGHT}`, "xc:black", ...lines, "-colorspace", "Gray", "-threshold", "45%", "-depth", "8", "gray:-"]);
  rmSync(dir, { recursive: true });
  if (picture.length !== WIDTH * HEIGHT) throw new Error(`${picture.length} pixels`);
  const encoded = runs([...picture].map((v) => v > 127));
  writeFileSync(join(import.meta.dirname, "stop-message.h"), header(encoded));
  console.log(`${encoded.length} bytes`);
}
