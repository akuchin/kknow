import { expect, test, type Page } from "@playwright/test";

import { editorText, menuItem, noteRow, openRowMenu, openWindow, statusMessage, t } from "./window";

test.beforeEach(async ({ page }) => {
  await openWindow(page);
});

test("an edit is saved and stays after the note opens again", async ({ page }) => {
  await noteRow(page, "Rust").click();
  await expect(page.locator("#note-title")).toHaveText("Rust");
  await expect(editorText(page)).toContainText("Lifetimes");

  await editorText(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("A new line from the test");
  await expect(statusMessage(page)).toHaveText(t("status.notSaved"));
  await expect(statusMessage(page)).toHaveText(t("status.saved"));

  await noteRow(page, "Index").click();
  await expect(page.locator("#note-title")).toHaveText("Index");
  await expect(editorText(page)).not.toContainText("A new line from the test");
  await noteRow(page, "Rust").click();
  await expect(editorText(page)).toContainText("A new line from the test");
});

test("back and forward walk the opened notes", async ({ page }) => {
  const back = page.locator("#nav-back");
  const forward = page.locator("#nav-forward");
  const title = page.locator("#note-title");
  await expect(back).toBeDisabled();
  await expect(forward).toBeDisabled();

  await noteRow(page, "Rust").click();
  await expect(title).toHaveText("Rust");
  await noteRow(page, "Branches").click();
  await expect(title).toHaveText("Branches");

  await back.click();
  await expect(title).toHaveText("Rust");
  await back.click();
  await expect(title).toHaveText("Index");
  await expect(back).toBeDisabled();

  await forward.click();
  await expect(title).toHaveText("Rust");
  await page.keyboard.press("ControlOrMeta+Alt+ArrowRight");
  await expect(title).toHaveText("Branches");
  await expect(forward).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft");
  await expect(title).toHaveText("Rust");
});

test("a link in the preview opens its note", async ({ page }) => {
  await page.locator("#preview a", { hasText: "Rust" }).click();
  await expect(page.locator("#note-title")).toHaveText("Rust");
  await expect(page.locator("#aside-backlinks-list")).toContainText("Contents");
});

test("the mode switch shows the editor, both panes or the preview", async ({ page }) => {
  const app = page.locator("#app");
  const pressed = (mode: string) => page.locator(`.mode-switch button[data-mode="${mode}"]`);
  await expect(app).toHaveAttribute("data-mode", "split");
  await expect(page.locator("#editor")).toBeVisible();
  await expect(page.locator("#preview")).toBeVisible();

  await pressed("read").click();
  await expect(app).toHaveAttribute("data-mode", "read");
  await expect(pressed("read")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#editor")).toBeHidden();
  await expect(page.locator("#preview h1")).toHaveText("Contents");

  await pressed("edit").click();
  await expect(app).toHaveAttribute("data-mode", "edit");
  await expect(page.locator("#editor")).toBeVisible();
  await expect(page.locator(".preview-pane")).toBeHidden();

  await noteRow(page, "Rust").click();
  await expect(app).toHaveAttribute("data-mode", "split");
  await noteRow(page, "Index").click();
  await expect(app).toHaveAttribute("data-mode", "edit");
});

test("in Read mode the blocks show their line numbers while the setting is on", async ({ page }) => {
  await noteRow(page, "Team/Meetings").click();
  await page.locator('.mode-switch button[data-mode="read"]').click();
  const mark = (line: number) => page.locator(`#preview .line-mark[data-line="${line}"]`);
  const number = (line: number) =>
    mark(line).evaluate((el) => getComputedStyle(el, "::after").content);

  await expect(page.locator("#app")).toHaveAttribute("data-line-numbers", "true");
  expect(await number(5)).toBe('"5"');
  expect(await number(7)).toBe('"7"');

  await page.locator("#status-lines").click();
  await expect(page.locator("#app")).toHaveAttribute("data-line-numbers", "false");
  expect(await number(5)).toBe("none");
});

test("the font size of a note changes from the status bar", async ({ page }) => {
  const value = page.locator("#status-scale-value");
  await expect(value).toHaveText("100%");

  await page.locator("#status-scale-larger").click();
  await expect(value).not.toHaveText("100%");
  const larger = await value.textContent();
  expect(parseInt(larger ?? "", 10)).toBeGreaterThan(100);
  await expect(page.locator("#preview")).toHaveCSS("font-size", /px$/);
  expect(
    await page.locator("#preview").evaluate((node) => node.style.getPropertyValue("--note-scale")),
  ).toBe(String(parseInt(larger!, 10) / 100));

  await noteRow(page, "Rust").click();
  await expect(value).toHaveText("100%");
  await noteRow(page, "Index").click();
  await expect(value).toHaveText(larger!);

  await value.click();
  await expect(value).toHaveText("100%");
});

test("the palette offers the commands of the open note only", async ({ page }) => {
  const palette = page.locator("#palette");
  const command = palette.locator(".palette-action", { hasText: "Send to Confluence" });
  await page.locator("#open-palette").click();
  await expect(command).toBeVisible();
  await page.keyboard.press("Escape");

  page.once("dialog", (dialog) => void dialog.accept());
  await openRowMenu(page, noteRow(page, "Index"));
  await menuItem(page, t("commands.note.delete")).click();
  await expect(page.locator("#note-title")).toHaveText(t("topbar.note.empty"));

  await page.locator("#open-palette").click();
  await expect(palette).toBeVisible();
  await expect(palette.locator(".palette-action").first()).toBeVisible();
  await expect(command).toHaveCount(0);
});

test("the note toolbar counts bookmarks and repeats the last command", async ({ page }) => {
  const count = page.locator("#bookmarks-count");
  const run = page.locator("#run-last");
  const command = "Send to Confluence";
  await expect(count).toHaveText("");
  await expect(run).toHaveAttribute("title", t("topbar.commands.title"));

  await noteRow(page, "Rust").click();
  await expect(count).toHaveText("2");

  await run.click();
  await menuItem(page, command).click();
  await expect(statusMessage(page)).toContainText(command);
  await expect(run).toHaveAttribute("title", t("topbar.commands.run", { name: command }));

  await noteRow(page, "Index").click();
  await expect(page.locator("#note-title")).toHaveText("Index");
  await expect(run).toHaveAttribute("title", t("topbar.commands.run", { name: command }));

  await editorText(page).click();
  await page.locator("#note-bookmarks").click();
  await menuItem(page, t("palette.action.bookmark")).click();
  await expect(count).toHaveText("1");
});

test("a long command shows its output as it goes and stops on request", async ({ page }) => {
  const float = page.locator("#run-float");
  const output = page.locator("#run-output");
  const stop = page.locator("#run-stop");
  page.on("dialog", (dialog) => void dialog.accept());

  const folder = page.locator('.folder-row[data-vault="notes"][data-path="Projects"] button.folder');
  await openRowMenu(page, folder);
  await menuItem(page, "Pack an archive").click();

  await expect(float).toBeVisible();
  await expect(stop).toBeVisible();
  await expect(output).toContainText("packing the archive…");
  await expect(output).not.toContainText("archive ready");

  await stop.click();
  await expect(page.locator("#run-summary")).toContainText(t("panel.run.stopped", { seconds: "" }).split(" ")[0]);
  await expect(stop).toBeHidden();
  await expect(output).not.toContainText("archive ready");
});

test("the copy button of a code block copies the code, in the preview and the editor", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const copied: string[] = [];
    (window as unknown as { copied: string[] }).copied = copied;
    navigator.clipboard.writeText = (text: string) => {
      copied.push(text);
      return Promise.resolve();
    };
  });
  await openWindow(page);
  const copied = () => page.evaluate(() => (window as unknown as { copied: string[] }).copied);
  const code = '// entry point\nfn main() {\n    let name = "kknow";\n    println!("{name}");\n}';

  await noteRow(page, "Projects/kknow").click();
  await page.locator('.mode-switch button[data-mode="read"]').click();
  const block = page.locator("#preview pre");
  await block.hover();
  const inPreview = block.locator(".code-copy");
  await inPreview.click();
  await expect(inPreview).toHaveAttribute("data-state", "copied");
  expect(await copied()).toEqual([code]);

  await page.locator('.mode-switch button[data-mode="edit"]').click();
  const widget = page.locator("#editor .cm-code-widget");
  await widget.hover();
  await widget.locator(".code-copy").click();
  expect(await copied()).toEqual([code, code]);
  await expect(widget).toBeVisible();
});

test("next bookmark goes through the bookmarks of the note and wraps", async ({ page }) => {
  const cursorAt = async (text: string) => {
    await page.keyboard.type("¶");
    await expect(page.locator(".cm-line", { hasText: `¶${text}` })).toHaveCount(1);
    await page.keyboard.press("Backspace");
  };
  const next = async () => {
    await page.locator("#open-palette").click();
    await page.getByRole("button", { name: t("palette.action.bookmarkNext") }).click();
  };

  await noteRow(page, "Rust").click();
  await expect(page.locator("#bookmarks-count")).toHaveText("2");
  await editorText(page).click();
  await page.keyboard.press("ControlOrMeta+Home");
  await next();
  await cursorAt("The language I write");
  await next();
  await cursorAt("Ownership and borrowing");
  await next();
  await cursorAt("The language I write");

  await page.keyboard.press("ControlOrMeta+Alt+ArrowDown");
  await cursorAt("Ownership and borrowing");
  await page.keyboard.press("ControlOrMeta+Alt+ArrowUp");
  await cursorAt("The language I write");
  await page.keyboard.press("ControlOrMeta+Alt+ArrowUp");
  await cursorAt("Ownership and borrowing");

  await noteRow(page, "Index").click();
  await expect(page.locator("#note-title")).toHaveText("Index");
  await expect(page.locator("#bookmarks-count")).toHaveText("");
  await next();
  await expect(statusMessage(page)).not.toHaveClass(/error/);
});

async function openRead(page: Page, id: string) {
  await noteRow(page, id).click();
  await page.locator('.mode-switch button[data-mode="read"]').click();
  await expect(page.locator("#app")).toHaveAttribute("data-mode", "read");
}

function boxes(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom };
    }),
  );
}

test("Read mode has an even rhythm: one block gap, a tight line height, headings closer to their text", async ({
  page,
}) => {
  await openRead(page, "Reading");
  const preview = page.locator("#preview");
  const paragraph = page.locator("#preview p").first();
  const gap = await preview.evaluate((node) => parseFloat(getComputedStyle(node).getPropertyValue("--block-gap")));
  expect(gap).toBeCloseTo(13.5, 1);
  expect(
    await page.locator("#preview h1").first().evaluate((node) => parseFloat(getComputedStyle(node).getPropertyValue("--block-gap"))),
  ).toBeCloseTo(13.5, 1);

  const font = await paragraph.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  const lineHeight = await paragraph.evaluate((node) => parseFloat(getComputedStyle(node).lineHeight));
  expect(Math.abs(lineHeight - font * 1.72)).toBeLessThan(0.5);

  const [h1, h2, first, second, articles, nothing] = await Promise.all([
    boxes(page, "#preview h1"),
    boxes(page, "#preview h2"),
    boxes(page, "#preview p"),
    boxes(page, "#preview p"),
    boxes(page, "#preview h2"),
    boxes(page, "#preview p"),
  ]);
  const content = await preview.evaluate((node) => {
    const style = getComputedStyle(node);
    return node.getBoundingClientRect().top + parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth);
  });
  expect(Math.abs(h1[0].top - content)).toBeLessThan(1);

  const books = h2[0];
  expect(first[0].top - books.bottom).toBeLessThan(books.top - h1[0].bottom);
  const articlesBox = articles[articles.length - 1];
  const before = nothing[nothing.length - 2];
  const after = nothing[nothing.length - 1];
  expect(after.top - articlesBox.bottom).toBeLessThan(articlesBox.top - before.bottom);
  expect(second.length).toBeGreaterThan(1);
  const pairs = second.slice(1).map((box, index) => box.top - second[index].bottom);
  const plain = pairs.find((distance) => Math.abs(distance - gap) < 1);
  expect(plain).toBeDefined();
});

test("the gap between paragraphs follows the note zoom", async ({ page }) => {
  await openRead(page, "Rust");
  const measure = async () => {
    const [a, b] = await boxes(page, "#preview p");
    const font = await page.locator("#preview p").first().evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    return { distance: b.top - a.bottom, font };
  };
  const before = await measure();
  await page.locator("#status-scale-larger").click();
  await expect(page.locator("#status-scale-value")).not.toHaveText("100%");
  const after = await measure();
  expect(Math.abs(after.distance - before.distance * (after.font / before.font))).toBeLessThan(1);
});

test("a line number and a bookmark ribbon of a block mark stand on the first line of the code block", async ({
  page,
}) => {
  await openRead(page, "Projects/kknow");
  await expect(page.locator("#app")).toHaveAttribute("data-line-numbers", "true");
  const mark = page.locator('#preview .line-mark.is-block[data-line="10"]');
  const range = async () => {
    const pre = await page.locator("#preview pre").evaluate((node) => {
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return { top: box.top, limit: box.top + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) };
    });
    return pre;
  };
  const limits = await range();
  const markTop = await mark.evaluate((node) => node.getBoundingClientRect().top);
  expect(markTop).toBeGreaterThanOrEqual(limits.top - 1);
  expect(markTop).toBeLessThanOrEqual(limits.limit);

  await mark.evaluate((node) => node.classList.add("is-bookmarked"));
  const ribbon = await mark.evaluate((node) => {
    const style = getComputedStyle(node, "::before");
    return node.getBoundingClientRect().top + parseFloat(style.marginTop);
  });
  expect(ribbon).toBeGreaterThanOrEqual(limits.top - 1);
  expect(ribbon).toBeLessThanOrEqual(limits.limit);
});
