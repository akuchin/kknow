import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

const variants: { id: string }[] = read("../../scripts/app-icons.json");

for (const locale of ["en", "ru"]) {
  test(`every app icon has a name in ${locale}`, () => {
    const dict: Record<string, string> = read(`../../locales/${locale}.json`);
    for (const { id } of variants) {
      assert.ok(dict[`appIcon.${id}`], `${locale}: appIcon.${id}`);
    }
  });
}
