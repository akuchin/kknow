import { expect, test, type Page } from "@playwright/test";

import { menuItem, noteRow, openRowMenu, openWindow, t } from "./window";

const input = (page: Page) => page.locator("#palette-input");
const rows = (page: Page) => page.locator("#palette-results button.palette-row");
const row = (page: Page, label: string) =>
  page.locator("#palette-results button.palette-row .palette-row-title", { hasText: label });
const readMode = t("palette.action.mode", { mode: t("mode.read") });
const editMode = t("palette.action.mode", { mode: t("mode.edit") });

async function closeOpenNote(page: Page): Promise<void> {
  await page.locator("#new-note").click();
  await page.locator("#new-note-name").fill("Drafts/Palette");
  await page.keyboard.press("Enter");
  await expect(page.locator("#note-title")).toHaveText("Palette");
  page.once("dialog", (dialog) => void dialog.accept());
  await openRowMenu(page, noteRow(page, "Drafts/Palette"));
  await menuItem(page, t("commands.note.delete")).click();
  await expect(page.locator("#note-title")).toHaveText(t("topbar.note.empty"));
}

test.beforeEach(async ({ page }) => {
  await openWindow(page);
});

test("without an open note the palette lists only the commands that apply", async ({ page }) => {
  await closeOpenNote(page);

  await page.keyboard.press("ControlOrMeta+Shift+p");
  await expect(input(page)).toHaveValue(">");
  await expect(input(page)).toBeFocused();
  await expect(page.locator("#palette")).toHaveAttribute("data-mode", "commands");
  await expect(row(page, t("palette.action.newNote"))).toBeVisible();
  await expect(row(page, t("palette.action.bookmark"))).toHaveCount(0);
  await expect(row(page, readMode)).toHaveCount(0);

  await page.keyboard.type(t("palette.action.newNote").slice(0, 3).toLowerCase());
  await expect(rows(page).first()).toContainText(t("palette.action.newNote"));
  await page.keyboard.press("Enter");
  await expect(page.locator("#palette")).not.toBeVisible();
  await expect(page.locator("#new-note-form")).toBeVisible();
});

test("with an open note the commands follow the note and the keys work", async ({ page }) => {
  await noteRow(page, "Rust").click();
  await page.locator('.mode-switch button[data-mode="edit"]').click();

  await page.keyboard.press("ControlOrMeta+Shift+p");
  await expect(row(page, editMode)).toHaveCount(0);
  await expect(row(page, readMode)).toBeVisible();
  const titles = await rows(page).locator(".palette-row-title").allTextContents();
  expect(titles.indexOf(readMode)).toBeLessThan(titles.indexOf(t("palette.action.newNote")));

  await expect(rows(page).first()).toHaveClass(/selected/);
  await page.keyboard.press("ArrowDown");
  await expect(rows(page).nth(1)).toHaveClass(/selected/);
  await page.keyboard.press("ArrowUp");
  await expect(rows(page).first()).toHaveClass(/selected/);

  await page.keyboard.type(readMode.toLowerCase());
  await expect(rows(page).first()).toContainText(readMode);
  await page.keyboard.press("Enter");
  await expect(page.locator("#app")).toHaveAttribute("data-mode", "read");

  await page.keyboard.press("ControlOrMeta+Shift+p");
  await expect(row(page, readMode)).toHaveCount(0);
  await expect(page.locator("#palette-results .palette-section")).toHaveCount(0);

  await page.keyboard.type(editMode.toLowerCase());
  await page.keyboard.press("Enter");
  await expect(page.locator("#app")).toHaveAttribute("data-mode", "edit");

  await page.keyboard.press("ControlOrMeta+Shift+p");
  await expect(page.locator("#palette-results .palette-section").first()).toHaveText(
    t("palette.recentCommands"),
  );
  await expect(rows(page).first()).toContainText(readMode);
  await page.keyboard.press("Escape");
  await expect(page.locator("#palette")).not.toBeVisible();
});

test("the > prefix switches between search and commands", async ({ page }) => {
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator("#palette")).toHaveAttribute("data-mode", "search");
  await expect(input(page)).toHaveValue("");

  await page.keyboard.type(">");
  await expect(page.locator("#palette")).toHaveAttribute("data-mode", "commands");

  await page.keyboard.press("Backspace");
  await expect(page.locator("#palette")).toHaveAttribute("data-mode", "search");
});
