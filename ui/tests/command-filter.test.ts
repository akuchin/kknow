import assert from "node:assert/strict";
import { test } from "node:test";

import {
  fuzzyScore,
  orderCommands,
  parseRecent,
  rememberCommand,
  type Orderable,
} from "../src/command-filter.ts";

const list: Orderable[] = [
  { id: "g1", label: "New note", group: "general" },
  { id: "n1", label: "Mode: Read", group: "note" },
  { id: "s1", label: "Bold", group: "selection" },
  { id: "g2", label: "Sync", group: "general" },
];

const ids = (commands: Orderable[]) => commands.map((command) => command.id);

test("fuzzy match accepts subsequences and ignores case", () => {
  assert.notEqual(fuzzyScore("New note", "nn"), null);
  assert.notEqual(fuzzyScore("New note", "NEWN"), null);
  assert.equal(fuzzyScore("New note", "xyz"), null);
  assert.equal(fuzzyScore("Sync", "ysn"), null);
});

test("fuzzy match ranks a word start above a scattered match", () => {
  const word = fuzzyScore("Open file", "file");
  const scattered = fuzzyScore("Configure all items", "file");
  assert.ok(word !== null && scattered !== null && word > scattered);
});

test("an empty query lists recent commands first and once", () => {
  const { recent, rest } = orderCommands(list, "", ["g2", "missing", "n1"]);
  assert.deepEqual(ids(recent), ["g2", "n1"]);
  assert.deepEqual(ids(rest), ["s1", "g1"]);
});

test("a query drops recent and keeps group order on ties", () => {
  const { recent, rest } = orderCommands(list, "o", ["g2"]);
  assert.deepEqual(recent, []);
  assert.deepEqual(ids(rest), ["n1", "s1", "g1"]);
});

test("a query hides commands that do not match", () => {
  assert.deepEqual(ids(orderCommands(list, "sy", []).rest), ["g2"]);
});

test("the recent list keeps 5 ids, newest first", () => {
  assert.deepEqual(rememberCommand(["a", "b"], "b"), ["b", "a"]);
  assert.equal(rememberCommand(["a", "b", "c", "d", "e"], "f").length, 5);
});

test("broken recent data reads as empty", () => {
  assert.deepEqual(parseRecent("{"), []);
  assert.deepEqual(parseRecent(null), []);
  assert.deepEqual(parseRecent('["a",1]'), ["a"]);
});
