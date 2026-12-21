import assert from "node:assert/strict";
import { test } from "node:test";

import type { NoteView } from "../src/api.ts";
import { breadcrumbParts } from "../src/window/breadcrumb.ts";

function view(id: string, file = false): NoteView {
  return { id, file } as NoteView;
}

test("a nested note lists the vault and its folders", () => {
  assert.deepEqual(breadcrumbParts(view("a/b/Note"), "Work"), ["Work", "a", "b"]);
});

test("a note at the root lists only the vault", () => {
  assert.deepEqual(breadcrumbParts(view("Note"), "Work"), ["Work"]);
});

test("a standalone file lists its last folder", () => {
  assert.deepEqual(breadcrumbParts(view("/home/me/docs/Note.md", true), "Work"), ["docs"]);
});

test("a missing vault name is skipped", () => {
  assert.deepEqual(breadcrumbParts(view("a/Note"), undefined), ["a"]);
});
