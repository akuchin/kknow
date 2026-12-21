import { expect, test } from "@playwright/test";

import { editorText, noteRow, openWindow, t } from "./window";

test.beforeEach(async ({ page }) => {
  await openWindow(page);
  await noteRow(page, "Rust").click();
  await expect(page.locator("#note-title")).toHaveText("Rust");
});

test("paper uses the system text font and one size for the preview and the editor", async ({ page }) => {
  const paragraph = page.locator(".preview p").first();
  const content = editorText(page);
  await expect(paragraph).toBeVisible();

  const family = (locator: typeof paragraph) =>
    locator.evaluate((node) => getComputedStyle(node).fontFamily);
  const size = (locator: typeof paragraph) =>
    locator.evaluate((node) => getComputedStyle(node).fontSize);

  const text = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--font-text").trim(),
  );
  expect(await family(paragraph)).toBe(text);
  expect(await family(content)).toBe(text);
  expect(await size(paragraph)).toBe("18px");
  expect(await size(content)).toBe(await size(paragraph));
});

test("paper headings use the heading color and the second level is italic", async ({ page }) => {
  await noteRow(page, "Reading").click();
  const heading = page.locator(".preview h2").first();
  await expect(heading).toBeVisible();

  const style = await heading.evaluate((node) => ({
    color: getComputedStyle(node).color,
    italic: getComputedStyle(node).fontStyle,
    expected: (() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--heading)";
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    })(),
  }));
  expect(style.color).toBe(style.expected);
  expect(style.italic).toBe("italic");
});

test("a theme without a reading font keeps the text font", async ({ page }) => {
  await page.locator("#status-more").click();
  await page.locator(".menu .menu-item", { hasText: new RegExp(`^${t("theme.light")}$`) }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  const paragraph = page.locator(".preview p").first();
  const [reading, text] = await paragraph.evaluate((node) => {
    const root = getComputedStyle(document.documentElement);
    return [getComputedStyle(node).fontFamily, root.getPropertyValue("--font-text").trim()];
  });
  expect(reading).toBe(text);
});

test("live preview keeps headings tight and blank lines short and unnumbered", async ({ page }) => {
  await noteRow(page, "Reading").click();
  await page.locator('.mode-switch button[data-mode="edit"]').click();
  await expect(page.locator("#app")).toHaveAttribute("data-line-numbers", "true");

  const heading = page.locator(".cm-line.cm-heading-1").first();
  await expect(heading).toBeVisible();
  const ratio = await heading.evaluate((node) => {
    const sizes = [...node.querySelectorAll("span")].map((span) => parseFloat(getComputedStyle(span).fontSize));
    return node.getBoundingClientRect().height / Math.max(...sizes);
  });
  expect(ratio).toBeLessThan(1.4);

  const blank = page.locator(".cm-line.cm-blank-line").first();
  const paragraph = page.locator(".cm-line:not(.cm-blank-line):not([class*='cm-heading'])").first();
  const height = (locator: typeof blank) => locator.evaluate((node) => node.getBoundingClientRect().height);
  expect(await height(blank)).toBeLessThan((await height(paragraph)) * 0.6);

  await expect(page.locator(".cm-lineNumbers .cm-blank-gutter").first()).toHaveText("");
  await expect(page.locator(".cm-lineNumbers .cm-heading-1-gutter").first()).toHaveText("1");

  const active = await page
    .locator(".cm-activeLine")
    .first()
    .evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(active).toBe("rgba(0, 0, 0, 0)");
});
