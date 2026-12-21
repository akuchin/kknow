import { expect, test } from "@playwright/test";

import { editorText, noteRow, openWindow, t } from "./window";

test.beforeEach(async ({ page }) => {
  await openWindow(page);
});

test("the note name shows once, as the last part of the breadcrumb", async ({ page }) => {
  await noteRow(page, "Projects/kknow").click();
  await expect(page.locator("#note-title")).toHaveText("kknow");
  await expect(page.locator("#note-path .crumb")).toHaveText(["notes (mock)", "Projects"]);
  await expect(page.locator("#note-path .crumb-sep")).toHaveCount(2);
  await expect(page.locator("#note-path .crumb-sep").first()).toHaveAttribute("aria-hidden", "true");
  const topbar = (await page.locator(".topbar").innerText()).split("kknow");
  expect(topbar).toHaveLength(2);

  await page.locator("#note-menu").click();
  await expect(page.locator(".menu")).toBeVisible();
});

test("a note at the vault root has only the vault in the breadcrumb", async ({ page }) => {
  await expect(page.locator("#note-path .crumb")).toHaveText(["notes (mock)"]);
  await expect(page.locator("#note-vault-label")).toBeVisible();
});

test("only the pressed mode shows its label", async ({ page }) => {
  const buttons = page.locator(".mode-switch button");
  for (const mode of ["edit", "split", "read"]) {
    await page.locator(`.mode-switch button[data-mode="${mode}"]`).click();
    for (const button of await buttons.all()) {
      const pressed = (await button.getAttribute("aria-pressed")) === "true";
      const label = button.locator(".mode-label");
      if (pressed) await expect(label).toHaveText(t(`mode.${mode}`));
      else await expect(label).toBeHidden();
    }
  }
});

test("a label in the filter toggles and keeps role checkbox", async ({ page }) => {
  const chip = page.locator("#label-filter .label-chip", { hasText: "#work" });
  await expect(chip).toHaveAttribute("role", "checkbox");
  await expect(chip).toHaveAttribute("aria-checked", "false");
  await chip.click();
  await expect(chip).toHaveAttribute("aria-checked", "true");
  await chip.click();
  await expect(chip).toHaveAttribute("aria-checked", "false");
});

test("the status bar shows the cursor line while editing and words in Read mode", async ({ page }) => {
  const words = page.locator("#status-words");
  await page.locator('.mode-switch button[data-mode="edit"]').click();
  await editorText(page).click();
  await expect(words).toHaveText(/^Строка \d+$/);
  await page.locator('.mode-switch button[data-mode="read"]').click();
  await expect(words).not.toHaveText(/^Строка/);
  await expect(words).toContainText(t("statusbar.minutes", { count: 1 }));
});

test("the MCP lamp is a dot without text and opens the float", async ({ page }) => {
  const lamp = page.locator("#status-mcp");
  await expect(lamp).toHaveAttribute("aria-label", "MCP");
  await expect(lamp).toHaveText("");
  await lamp.click();
  await expect(page.locator("#mcp-float")).toBeVisible();
});
