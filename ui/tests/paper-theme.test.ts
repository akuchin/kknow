import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../src/styles.css"), "utf8");
const paper = JSON.parse(
  readFileSync(join(here, "../../crates/kknow-app/themes/paper.json"), "utf8"),
) as { variables: Record<string, string> };

function luminance(hex: string): number {
  const channel = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

test("every font file in the stylesheet is a bundled relative file", () => {
  const sources = [...css.matchAll(/@font-face\s*{[^}]*?src:\s*url\(([^)]+)\)/g)].map(
    (found) => found[1],
  );
  assert.equal(sources.length, 4);
  for (const source of sources) {
    assert.match(source, /^\.\/fonts\/literata\/[\w-]+\.woff2$/);
    assert.ok(existsSync(join(here, "../src", source)), source);
  }
  assert.ok(existsSync(join(here, "../src/fonts/literata/OFL.txt")));
  assert.doesNotMatch(css, /url\(\s*["']?https?:/);
});

test("every code color of paper reads on the soft background", () => {
  const soft = paper.variables["bg-soft"];
  const colors = Object.entries(paper.variables).filter(([name]) => name.startsWith("code-"));
  assert.equal(colors.length, 6);
  for (const [name, color] of colors) {
    assert.ok(contrast(color, soft) >= 4.5, `${name}: ${contrast(color, soft).toFixed(2)}`);
  }
});
