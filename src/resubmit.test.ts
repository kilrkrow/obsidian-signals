import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
// Node runs this file with type stripping, which needs the explicit .ts extension.
// @ts-expect-error TS5097: the plugin build never imports this test file.
import { cardFromNote, isGridNote } from "./cards.ts";
import {
  buttonState,
  choosePill,
  DEFAULT_NOTES_FOLDER,
  frontmatterRange,
  isPrevBackup,
  isResubmitFlagged,
  isSignalsYoutubeNote,
  normalizeNotesFolder,
  readSignalsStatus,
  setResubmitFlag,
  // @ts-expect-error TS5097: the plugin build never imports this test file.
} from "./resubmit.ts";

const fixture = (name: string) => readFileSync(new URL(`../test/fixtures/resubmit/${name}`, import.meta.url), "utf8");

/** Minimal YAML reader for assertions: top-level `key: value` lines of the frontmatter block. */
function frontmatterLines(text: string): string[] {
  const range = frontmatterRange(text.replace(/^\uFEFF/, ""));
  if (!range.exists) return [];
  return text.replace(/^\uFEFF/, "").slice(range.from, range.to).split(/\r?\n/).filter(Boolean);
}

function lineDiff(before: string, after: string): { removed: string[]; added: string[] } {
  // Compare lines without their line endings; line endings are checked separately.
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  // Longest common subsequence to report removed/added lines.
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const removed: string[] = [];
  const added: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      removed.push(a[i++]);
    } else {
      added.push(b[j++]);
    }
  }
  while (i < a.length) removed.push(a[i++]);
  while (j < b.length) added.push(b[j++]);
  return { removed, added };
}

// --- Flag reading (C2) -------------------------------------------------------

test("flag: boolean true and string true (any case) are queued", () => {
  assert.equal(isResubmitFlagged({ signals_resubmit: true }), true);
  assert.equal(isResubmitFlagged({ signals_resubmit: "true" }), true);
  assert.equal(isResubmitFlagged({ signals_resubmit: "TRUE" }), true);
  assert.equal(isResubmitFlagged({ signals_resubmit: " True " }), true);
});

test("flag: missing, false, string false and other values are not queued", () => {
  assert.equal(isResubmitFlagged({}), false);
  assert.equal(isResubmitFlagged(null), false);
  assert.equal(isResubmitFlagged({ signals_resubmit: false }), false);
  assert.equal(isResubmitFlagged({ signals_resubmit: "false" }), false);
  assert.equal(isResubmitFlagged({ signals_resubmit: "yes" }), false);
  assert.equal(isResubmitFlagged({ signals_resubmit: 1 }), false);
});

test("optional status field is read only when present and known", () => {
  assert.equal(readSignalsStatus({}), "");
  assert.equal(readSignalsStatus({ signals_status: "ok" }), "ok");
  assert.equal(readSignalsStatus({ signals_status: "no-transcript" }), "no-transcript");
  assert.equal(readSignalsStatus({ signals_status: "no-transcript-final" }), "no-transcript-final");
  assert.equal(readSignalsStatus({ signals_status: "weird" }), "");
});

// --- Pill choice and priority (P-D) ------------------------------------------

test("pill: queued wins over the optional no-transcript status", () => {
  assert.deepEqual(choosePill({ signals_resubmit: true, signals_status: "no-transcript-final" }, true), {
    label: "queued",
    kind: "queued",
  });
  assert.deepEqual(choosePill({ signals_resubmit: "TRUE" }, true), { label: "queued", kind: "queued" });
});

test("pill: optional no-transcript statuses show 'no transcript'", () => {
  assert.deepEqual(choosePill({ signals_status: "no-transcript" }, true), { label: "no transcript", kind: "no-transcript" });
  assert.deepEqual(choosePill({ signals_resubmit: false, signals_status: "no-transcript-final" }, true), {
    label: "no transcript",
    kind: "no-transcript",
  });
});

test("pill: false, missing or 'false' flag keeps the normal collection_status pill", () => {
  for (const fm of [{}, { signals_resubmit: false }, { signals_resubmit: "false" }, { signals_status: "ok" }]) {
    assert.equal(choosePill(fm, true).kind, null);
  }
});

test("pill: feature off never adds a pill (default off)", () => {
  assert.equal(choosePill({ signals_resubmit: true }, false).kind, null);
  assert.equal(choosePill({ signals_status: "no-transcript" }, false).kind, null);
});

// --- YouTube note detection (P-B) --------------------------------------------

const note = (basename: string, folder = "Notes/YouTube/") => ({ path: folder + basename, basename });

test("detect: id field with an 11-character YouTube id", () => {
  assert.equal(isSignalsYoutubeNote(note("anything.md"), { id: "4z2i6UsQG1k" }), true);
});

test("detect: no id but an 11-character YouTube id file name", () => {
  assert.equal(isSignalsYoutubeNote(note("4z2i6UsQG1k.md"), {}), true);
  assert.equal(isSignalsYoutubeNote(note("4z2i6UsQG1k.md"), null), true);
});

test("detect: backfill shape with type pattern and an id is a YouTube note; type is not checked", () => {
  assert.equal(isSignalsYoutubeNote(note("4z2i6UsQG1k.md"), { type: "pattern", id: "4z2i6UsQG1k" }), true);
});

test("detect: type youtube without id and with a non-id file name is not a YouTube note", () => {
  assert.equal(isSignalsYoutubeNote(note("Some meeting.md"), { type: "youtube" }), false);
});

test("detect: an id that is not 11 characters does not fall back to the file name", () => {
  assert.equal(isSignalsYoutubeNote(note("4z2i6UsQG1k.md"), { id: "short" }), false);
});

test("detect: backup copies *.prev.md and *.prev-<stamp>.md are ignored even with an id", () => {
  assert.equal(isPrevBackup("Notes/YouTube/4z2i6UsQG1k.prev.md"), true);
  assert.equal(isPrevBackup("Notes/YouTube/4z2i6UsQG1k.prev-2026-12-07-1600.md"), true);
  assert.equal(isPrevBackup("Notes/YouTube/4z2i6UsQG1k.PREV.md"), true);
  assert.equal(isPrevBackup("Notes/YouTube/4z2i6UsQG1k.md"), false);
  assert.equal(isPrevBackup("Notes/YouTube/preview.md"), false);
  assert.equal(isSignalsYoutubeNote(note("4z2i6UsQG1k.prev.md"), { id: "4z2i6UsQG1k" }), false);
  assert.equal(isSignalsYoutubeNote(note("4z2i6UsQG1k.prev-2026-12-07-1600.md"), { id: "4z2i6UsQG1k" }), false);
});

// --- Notes folder (P-E) ------------------------------------------------------

test("notes folder: default and normalization", () => {
  assert.equal(DEFAULT_NOTES_FOLDER, "Machine/Reference/YouTube/");
  assert.equal(normalizeNotesFolder(""), DEFAULT_NOTES_FOLDER);
  assert.equal(normalizeNotesFolder("   "), DEFAULT_NOTES_FOLDER);
  assert.equal(normalizeNotesFolder(undefined), DEFAULT_NOTES_FOLDER);
  assert.equal(normalizeNotesFolder("Signals/YouTube"), "Signals/YouTube/");
  assert.equal(normalizeNotesFolder("/Signals/YouTube/"), "Signals/YouTube/");
  assert.equal(normalizeNotesFolder("Signals\\YouTube"), "Signals/YouTube/");
});

test("grid: default folder lists the same notes as before; backup copies are left out", () => {
  assert.equal(isGridNote("Machine/Reference/YouTube/4z2i6UsQG1k.md", DEFAULT_NOTES_FOLDER), true);
  assert.equal(isGridNote("Signals/YouTube/4z2i6UsQG1k.md", DEFAULT_NOTES_FOLDER), false);
  assert.equal(isGridNote("Machine/Reference/YouTubeOther/x.md", DEFAULT_NOTES_FOLDER), false);
  assert.equal(isGridNote("Machine/Reference/YouTube/4z2i6UsQG1k.prev.md", DEFAULT_NOTES_FOLDER), false);
  assert.equal(isGridNote("Machine/Reference/YouTube/4z2i6UsQG1k.prev-2026-12-07-1600.md", DEFAULT_NOTES_FOLDER), false);
});

test("grid: a custom folder lists that folder's notes, still without backup copies", () => {
  assert.equal(isGridNote("Signals/YouTube/4z2i6UsQG1k.md", "Signals/YouTube"), true);
  assert.equal(isGridNote("Signals/YouTube/4z2i6UsQG1k.prev.md", "Signals/YouTube"), false);
  assert.equal(isGridNote("Signals/YouTube/4z2i6UsQG1k.prev-2026-12-07-1600.md", "Signals/YouTube"), false);
  assert.equal(isGridNote("Machine/Reference/YouTube/4z2i6UsQG1k.md", "Signals/YouTube"), false);
});

// --- Card fields -------------------------------------------------------------

test("card reads the resubmit flag and optional status from the backfill note format", () => {
  const card = cardFromNote("Signals/YouTube/4z2i6UsQG1k.md", fixture("backfill-queued.md"));
  assert.equal(card.id, "4z2i6UsQG1k");
  assert.equal(card.title, "A synthetic \"quoted\": title");
  assert.equal(card.status, "ok");
  assert.equal(card.resubmit, true);
  assert.equal(card.signalsStatus, "");
  const plain = cardFromNote("Signals/YouTube/7c8dMffFADA.md", fixture("backfill.md"));
  assert.equal(plain.resubmit, false);
});

test("card reads the last frontmatter key of a CRLF note (Windows checkout)", () => {
  const crlf = fixture("backfill-queued.md").replace(/\r?\n/g, "\r\n");
  const card = cardFromNote("Signals/YouTube/4z2i6UsQG1k.md", crlf);
  assert.equal(card.resubmit, true);
  assert.equal(card.title, "A synthetic \"quoted\": title");
});

// --- Byte-preserving flag write (P-A) ----------------------------------------

for (const name of ["backfill.md", "backfill-crlf.md", "backfill-unknown-props.md"]) {
  test(`write: adds exactly one line 'signals_resubmit: true' to ${name}`, () => {
    const before = fixture(name);
    const result = setResubmitFlag(before);
    assert.equal(result.edit, "added");
    const diff = lineDiff(before, result.text);
    assert.deepEqual(diff.removed, []);
    assert.deepEqual(diff.added, ["signals_resubmit: true"]);
    // Same line endings as the file: exactly one more line ending of the file's own kind.
    const crlf = (t: string) => (t.match(/\r\n/g) ?? []).length;
    const lf = (t: string) => (t.match(/(^|[^\r])\n/g) ?? []).length;
    if (before.includes("\r\n")) {
      assert.equal(crlf(result.text), crlf(before) + 1);
      assert.equal(lf(result.text), 0);
    } else {
      assert.equal(lf(result.text), lf(before) + 1);
      assert.equal(crlf(result.text), 0);
    }
    // The new line sits inside the frontmatter, before the closing ---.
    const lines = frontmatterLines(result.text);
    assert.equal(lines[lines.length - 1].replace(/\r$/, ""), "signals_resubmit: true");
  });
}

test("write: an existing false flag is flipped in place, attempt count untouched", () => {
  const before = fixture("backfill-flag-false.md");
  assert.ok(before.includes("signals_resubmit_attempts: 2"));
  const result = setResubmitFlag(before);
  assert.equal(result.edit, "updated");
  const diff = lineDiff(before, result.text);
  assert.deepEqual(diff.removed, ["signals_resubmit: false"]);
  assert.deepEqual(diff.added, ["signals_resubmit: true"]);
  assert.ok(result.text.includes("signals_resubmit_attempts: 2"));
});

test("write: an already queued note is left byte-identical", () => {
  const before = fixture("backfill-queued.md");
  const result = setResubmitFlag(before);
  assert.equal(result.edit, "unchanged");
  assert.equal(result.text, before);
});

test("write: unquoted TRUE and quoted 'true' are already queued, no duplicate key", () => {
  for (const value of ["TRUE", "True", '"true"', "'True'"]) {
    const before = `---\nid: 4z2i6UsQG1k\nsignals_resubmit: ${value}\n---\nbody\n`;
    const result = setResubmitFlag(before);
    assert.equal(result.edit, "unchanged", value);
    assert.equal(result.text, before, value);
  }
});

test("write: YAML 1.1 spellings 'yes' and 'on' are strings in YAML 1.2, so they are replaced by true", () => {
  for (const value of ["yes", "on"]) {
    const before = `---\nid: 4z2i6UsQG1k\nsignals_resubmit: ${value}\n---\nbody\n`;
    const result = setResubmitFlag(before);
    assert.equal(result.edit, "updated", value);
    assert.equal(result.text, "---\nid: 4z2i6UsQG1k\nsignals_resubmit: true\n---\nbody\n", value);
  }
});

test("write: inline comment on an existing flag line is kept", () => {
  const before = "---\nid: 4z2i6UsQG1k\nsignals_resubmit: false # set by hand\n---\n";
  assert.equal(setResubmitFlag(before).text, "---\nid: 4z2i6UsQG1k\nsignals_resubmit: true # set by hand\n---\n");
});

test("write: a note without frontmatter gets a new block; CRLF files get CRLF", () => {
  assert.equal(setResubmitFlag("# Title\n").text, "---\nsignals_resubmit: true\n---\n# Title\n");
  assert.equal(setResubmitFlag("# Title\r\n").text, "---\r\nsignals_resubmit: true\r\n---\r\n# Title\r\n");
});

test("write: ambiguous YAML (nested or repeated key, unclosed block) is skipped unchanged", () => {
  for (const before of [
    "---\nid: x\nsignals_resubmit: false\nsignals_resubmit: false\n---\n",
    "---\nid: x\nno closing fence\n",
  ]) {
    const result = setResubmitFlag(before);
    assert.equal(result.edit, "skipped");
    assert.equal(result.text, before);
  }
});

test("write: running twice is idempotent", () => {
  const once = setResubmitFlag(fixture("backfill.md"));
  const twice = setResubmitFlag(once.text);
  assert.equal(twice.edit, "unchanged");
  assert.equal(twice.text, once.text);
});

// --- Note button state (P-C) -------------------------------------------------

test("button: labels for idle, queued and optional gave-up status; queued wins", () => {
  assert.deepEqual(buttonState({}), { label: "Resubmit for AI summary", disabled: false, queued: false });
  assert.deepEqual(buttonState({ signals_resubmit: "true" }), { label: "Queued...", disabled: true, queued: true });
  assert.deepEqual(buttonState({ signals_status: "no-transcript-final" }), {
    label: "No transcript (gave up)",
    disabled: false,
    queued: false,
  });
  assert.equal(buttonState({ signals_resubmit: true, signals_status: "no-transcript-final" }).label, "Queued...");
});

test("prev: exactly <name>.prev.md and <name>.prev-<YYYY-MM-DD-HHMM>.md are backup copies", () => {
  assert.equal(isPrevBackup("Notes/YouTube/4z2i6UsQG1k.prev.md"), true);
  assert.equal(isPrevBackup("Notes/YouTube/4z2i6UsQG1k.prev-2026-12-07-1600.md"), true);
  assert.equal(isPrevBackup("Notes/YouTube/4z2i6UsQG1k.prev-anything.md"), false);
  for (const name of ["x.prevx.md", "4z2i6UsQG1k.preview.md", "4z2i6UsQG1k.prev2.md", "4z2i6UsQG1k.prev-.md", "notes.prev.backup.md", ".prev.md", "prev.md"]) {
    assert.equal(isPrevBackup(`Notes/YouTube/${name}`), false, name);
  }
  assert.equal(isPrevBackup("Notes/YouTube/preview.md"), false);
  assert.equal(isPrevBackup("Notes/prev/4z2i6UsQG1k.md"), false);
});

test("write: text inside a multi-line value is never treated as the key", () => {
  const quoted = '---\ndescription: "line one\nsignals_resubmit: false\nline three"\nid: 4z2i6UsQG1k\n---\nbody\n';
  const r1 = setResubmitFlag(quoted);
  assert.equal(r1.edit, "added");
  assert.ok(r1.text.includes("signals_resubmit: false\nline three"), "value text untouched");
  assert.ok(r1.text.includes('id: 4z2i6UsQG1k\nsignals_resubmit: true\n---'));
  const block = "---\nnotes: |\n  signals_resubmit: false\nid: 4z2i6UsQG1k\n---\n";
  const r2 = setResubmitFlag(block);
  assert.equal(r2.edit, "added");
  assert.ok(r2.text.includes("  signals_resubmit: false\nid: 4z2i6UsQG1k\nsignals_resubmit: true\n---"));
});

test("write: multi-line quoted and flow values are handled, and the key's own multi-line value is left alone", () => {
  const indented = '---\ndescription: "line one\n  signals_resubmit: false\n  line three"\nid: 4z2i6UsQG1k\n---\n';
  const r1 = setResubmitFlag(indented);
  assert.equal(r1.edit, "added");
  assert.equal(r1.text, '---\ndescription: "line one\n  signals_resubmit: false\n  line three"\nid: 4z2i6UsQG1k\nsignals_resubmit: true\n---\n');
  const flow = "---\nmeta: {a: 1,\n  signals_resubmit: false}\nid: a\n---\n";
  const r2 = setResubmitFlag(flow);
  assert.equal(r2.edit, "added");
  assert.equal(r2.text, "---\nmeta: {a: 1,\n  signals_resubmit: false}\nid: a\nsignals_resubmit: true\n---\n");
  const own = '---\nsignals_resubmit: "false\n  x"\nid: a\n---\n';
  const r3 = setResubmitFlag(own);
  assert.equal(r3.edit, "skipped");
  assert.equal(r3.text, own);
  const crlfBlock = "---\r\nnotes: |\r\n  signals_resubmit: false\r\nid: a\r\n---\r\n";
  const r4 = setResubmitFlag(crlfBlock);
  assert.equal(r4.edit, "added");
  assert.equal(r4.text, "---\r\nnotes: |\r\n  signals_resubmit: false\r\nid: a\r\nsignals_resubmit: true\r\n---\r\n");
});

// --- Fix round 4 (critic L1, L2, L3, N3, N4) ----------------------------------

test("L1: a quoted key is recognised and replaced, not duplicated", () => {
  for (const key of ['"signals_resubmit"', "'signals_resubmit'"]) {
    const before = `---\nid: 4z2i6UsQG1k\n${key}: false\n---\n`;
    const result = setResubmitFlag(before);
    assert.equal(result.edit, "updated", key);
    assert.equal(result.text, `---\nid: 4z2i6UsQG1k\n${key}: true\n---\n`, key);
    const queued = `---\n${key}: true\nid: a\n---\n`;
    assert.equal(setResubmitFlag(queued).edit, "unchanged", key);
  }
  const mixed = "---\n'signals_resubmit': false\nsignals_resubmit: false\n---\n";
  assert.equal(setResubmitFlag(mixed).edit, "skipped");
});

test("L1: a flow-map frontmatter is refused and left unchanged", () => {
  for (const before of ["---\n{id: a, signals_resubmit: false}\n---\n", "---\n{\n  id: a\n}\n---\n"]) {
    const result = setResubmitFlag(before);
    assert.equal(result.edit, "skipped");
    assert.equal(result.text, before);
  }
});

test("L2: a plain flag value that continues on indented lines is refused, never reported queued", () => {
  for (const before of [
    "---\nid: 4z2i6UsQG1k\nsignals_resubmit: false\n  continued\n---\n",
    "---\nid: 4z2i6UsQG1k\nsignals_resubmit: true\n  continued\n---\n",
    "---\nnotes: first line\nsignals_resubmit: false\n  ]\n---\n",
  ]) {
    const result = setResubmitFlag(before);
    assert.equal(result.edit, "skipped");
    assert.equal(result.text, before);
  }
});

test("N4: blank lines or spaces before the opening --- are refused (Obsidian sees no frontmatter)", () => {
  for (const before of [
    "\n---\nid: 4z2i6UsQG1k\ntitle: t\n---\nbody\n",
    "\r\n---\r\nid: 4z2i6UsQG1k\r\n---\r\n",
    "  ---\nid: a\n---\n",
    "--- \nid: a\n---\n",
  ]) {
    const result = setResubmitFlag(before);
    assert.equal(result.edit, "skipped", JSON.stringify(before));
    assert.equal(result.text, before);
  }
});

test("N3: the grid parser reads single-quoted 'true' like the note button", () => {
  const card = cardFromNote("Machine/Reference/YouTube/4z2i6UsQG1k.md", "---\nid: 4z2i6UsQG1k\nsignals_resubmit: 'true'\n---\n");
  assert.equal(card.resubmit, true);
  assert.equal(choosePill({ signals_resubmit: card.resubmit }, true).kind, "queued");
});
