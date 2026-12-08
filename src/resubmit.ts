/**
 * "Resubmit for AI summary" - pure helpers (no Obsidian imports, so they run under node:test).
 *
 * Frontmatter contract with an external process that re-collects a note:
 * - `signals_resubmit: true`  the note is queued. The plugin sets it to true. The external
 *   process clears it (false or removed) after it handles the note.
 * - `signals_status`         optional: `ok`, `no-transcript`, `no-transcript-final`.
 * - `signals_reprocessed_at` optional: UTC ISO stamp written when a resubmit finishes.
 * - `signals_resubmit_attempts` is owned by the external process. The plugin never reads it
 *   for logic and never writes it.
 *
 * Every state here is derived only from the note's frontmatter and file name. There is no
 * timer, date check or expiry, so a queued note stays queued across long gaps between runs
 * of the external process.
 */

export const RESUBMIT_KEY = "signals_resubmit";
export const STATUS_KEY = "signals_status";

export const DEFAULT_NOTES_FOLDER = "Machine/Reference/YouTube/";

export const BUTTON_LABEL_IDLE = "Resubmit for AI summary";
export const BUTTON_LABEL_QUEUED = "Queued...";
export const BUTTON_LABEL_GAVE_UP = "No transcript (gave up)";

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** Backup copies an external process may leave next to a note: `<id>.prev.md`, `<id>.prev-<stamp>.md`. */
const PREV_BACKUP = /\.prev[^/]*\.md$/i;

export function basename(path: string): string {
  return path.replace(/^.*\//, "");
}

export function isPrevBackup(path: string): boolean {
  return PREV_BACKUP.test(basename(path));
}

/** Normalizes a user-entered notes folder to `a/b/` form. Blank means the default folder. */
export function normalizeNotesFolder(raw: string | null | undefined): string {
  let value = (raw ?? "").trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  value = value.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!value || value === ".") return DEFAULT_NOTES_FOLDER;
  return `${value}/`;
}

/** True when `path` is a markdown note directly or indirectly inside `folder`. */
export function isInNotesFolder(path: string, folder: string): boolean {
  if (!path.toLowerCase().endsWith(".md")) return false;
  return path.startsWith(normalizeNotesFolder(folder));
}

type Frontmatter = Record<string, unknown> | null | undefined;

function scalar(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/** Boolean `true` and the string `"true"` (any case) count as queued. Everything else does not. */
export function isResubmitFlagged(frontmatter: Frontmatter): boolean {
  if (!frontmatter) return false;
  const value = frontmatter[RESUBMIT_KEY];
  if (value === true) return true;
  return typeof value === "string" && value.trim().toLowerCase() === "true";
}

export type SignalsStatus = "ok" | "no-transcript" | "no-transcript-final" | "";

export function readSignalsStatus(frontmatter: Frontmatter): SignalsStatus {
  const value = scalar(frontmatter?.[STATUS_KEY]).toLowerCase();
  if (value === "ok" || value === "no-transcript" || value === "no-transcript-final") return value;
  return "";
}

export interface NoteRef {
  path: string;
  basename: string;
}

/**
 * A Signals YouTube note: an `id` frontmatter field that is an 11-character YouTube id, or
 * no `id` but a file name that is one. `type` is deliberately not checked. Backup copies
 * (`*.prev.md`, `*.prev-*.md`) are never Signals YouTube notes.
 */
export function isSignalsYoutubeNote(file: NoteRef, frontmatter: Frontmatter): boolean {
  if (!file.basename.toLowerCase().endsWith(".md")) return false;
  if (isPrevBackup(file.basename)) return false;
  const hasId = !!frontmatter && Object.prototype.hasOwnProperty.call(frontmatter, "id") && scalar(frontmatter.id) !== "";
  if (hasId) return YOUTUBE_ID.test(scalar(frontmatter?.id));
  return YOUTUBE_ID.test(file.basename.replace(/\.md$/i, ""));
}

export type PillKind = "queued" | "no-transcript";

export interface Pill {
  label: string;
  /** Extra pill class suffix, e.g. `queued` -> `.signals-pill.is-queued`. Null keeps the card's own status. */
  kind: PillKind | null;
}

/**
 * Grid pill choice. Priority: queued (flag true) > no transcript (optional status) > the
 * card's normal `collection_status` pill (kind null). With the feature off nothing changes.
 */
export function choosePill(frontmatter: Frontmatter, featureEnabled: boolean): Pill {
  if (!featureEnabled) return { label: "", kind: null };
  if (isResubmitFlagged(frontmatter)) return { label: "queued", kind: "queued" };
  const status = readSignalsStatus(frontmatter);
  if (status === "no-transcript" || status === "no-transcript-final") return { label: "no transcript", kind: "no-transcript" };
  return { label: "", kind: null };
}

export interface ButtonState {
  label: string;
  disabled: boolean;
  queued: boolean;
}

/** Note button state. Queued wins over the optional gave-up status. */
export function buttonState(frontmatter: Frontmatter): ButtonState {
  if (isResubmitFlagged(frontmatter)) return { label: BUTTON_LABEL_QUEUED, disabled: true, queued: true };
  if (readSignalsStatus(frontmatter) === "no-transcript-final") {
    return { label: BUTTON_LABEL_GAVE_UP, disabled: false, queued: false };
  }
  return { label: BUTTON_LABEL_IDLE, disabled: false, queued: false };
}

// ---------------------------------------------------------------------------
// Frontmatter text edit
// ---------------------------------------------------------------------------

interface FrontmatterRange {
  exists: boolean;
  /** Offset of the first frontmatter content character (after the opening `---\n`). */
  from: number;
  /** Offset of the closing `---` line start. */
  to: number;
}

const OPEN_RE = /^---(\r?\n)/;
const CLOSE_RE = /---(\r?\n|$)/g;

/**
 * Locates the frontmatter block the same way Obsidian's getFrontMatterInfo does: the file
 * starts with `---\n`, and the block ends at the next `---` that starts a line.
 */
export function frontmatterRange(text: string): FrontmatterRange {
  const open = OPEN_RE.exec(text);
  if (!open) return { exists: false, from: 0, to: 0 };
  const start = open[0].length;
  CLOSE_RE.lastIndex = start;
  let close = CLOSE_RE.exec(text);
  while (close && text.charAt(close.index - 1) !== "\n") close = CLOSE_RE.exec(text);
  if (!close) return { exists: false, from: 0, to: 0 };
  return { exists: true, from: start, to: close.index };
}

const KEY_LINE = /^signals_resubmit[ \t]*:(.*)$/;
const BLOCK_SCALAR = /^[|>][+-]?\d*[ \t]*(#.*)?$/;

/**
 * True when the top-level `signals_resubmit` line already reads as flagged. YAML 1.1 boolean
 * spellings (`yes`, `on`) are treated as flagged too, so the plugin never writes a duplicate key.
 */
function lineIsFlagged(rawValue: string): boolean {
  let value = rawValue.trim();
  const comment = value.search(/\s#/);
  if (comment >= 0) value = value.slice(0, comment).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return /^(true|yes|on)$/i.test(value);
}

export type FlagEdit = "added" | "updated" | "unchanged" | "skipped";

export interface FlagResult {
  text: string;
  edit: FlagEdit;
}

/**
 * Returns `text` with top-level `signals_resubmit: true` in its frontmatter, changing as few
 * bytes as possible: one inserted line, or the value on the existing key line. Every other
 * byte (other properties, quoting, list style, line endings, body) is kept as is.
 *
 * It skips (returns the input) when the key is nested, repeated, or uses a block scalar,
 * because a line edit could then produce invalid or ambiguous YAML. Lines that continue a
 * multi-line value are not treated as keys. `multilineContinuationLines` marks lines that continue a multi-line YAML value (block scalars `|`/`>` and quoted
 * scalars that span lines), so text inside a value is never mistaken for a key.
 */
function scanMultilineValues(lines: string[]): { continuation: boolean[]; unbalanced: boolean } {
  const result = new Array<boolean>(lines.length).fill(false);
  let blockIndent: number | null = null;
  let quote: '"' | "'" | null = null;
  let flowDepth = 0;
  lines.forEach((line, index) => {
    const text = line.replace(/\r?\n$/, "");
    if (quote) {
      result[index] = true;
      const closed = quoteClosedAt(text, quote, 0);
      if (closed >= 0) {
        quote = null;
        flowDepth += flowDelta(text, closed);
      }
      return;
    }
    const indent = /^[ \t]*/.exec(text)?.[0].length ?? 0;
    if (blockIndent !== null) {
      if (text.trim() === "" || indent > blockIndent) {
        result[index] = true;
        return;
      }
      blockIndent = null;
    }
    if (flowDepth > 0) {
      result[index] = true;
      const scan = scanFlowAndQuotes(text, 0);
      flowDepth += scan.delta;
      quote = scan.quote;
      return;
    }
    const kv = /^(?:- )?[^:#][^:]*:(?:[ \t]+(.*))?$/.exec(text);
    const value = kv?.[1]?.trim() ?? "";
    if (/^[|>][+-]?\d*[ \t]*(#.*)?$/.test(value)) {
      blockIndent = indent;
      return;
    }
    const colon = kv ? text.indexOf(":", text.search(/\S/)) : -1;
    const scan = scanFlowAndQuotes(text, colon >= 0 ? colon + 1 : text.search(/\S/));
    flowDepth += scan.delta;
    quote = scan.quote;
  });
  return { continuation: result, unbalanced: quote !== null || flowDepth > 0 };
}

/** Tracks `[`/`{` depth outside quotes from `from`; returns the open quote at end of line, if any. */
function scanFlowAndQuotes(text: string, from: number): { delta: number; quote: '"' | "'" | null } {
  let delta = 0;
  let i = Math.max(from, 0);
  while (i < text.length) {
    const ch = text[i];
    if ((ch === '"' || ch === "'") && (i === 0 || /[\s:\[{,]/.test(text[i - 1]))) {
      const closed = quoteClosedAt(text, ch, i + 1);
      if (closed < 0) return { delta, quote: ch };
      i = closed;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(text[i - 1]))) break; // comment
    if (ch === "[" || ch === "{") delta++;
    if (ch === "]" || ch === "}") delta--;
    i++;
  }
  return { delta, quote: null };
}

function flowDelta(text: string, from: number): number {
  return scanFlowAndQuotes(text, from).delta;
}

function quoteClosedAt(text: string, quote: '"' | "'", from: number): number {
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (quote === '"' && ch === "\\") {
      i++;
      continue;
    }
    if (ch === quote) {
      if (quote === "'" && text[i + 1] === "'") {
        i++;
        continue;
      }
      return i + 1;
    }
  }
  return -1;
}

export function setResubmitFlag(text: string): FlagResult {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = text.slice(bom.length);
  const range = frontmatterRange(body);
  const fileEol = /\r\n/.test(body) && !/(^|[^\r])\n/.test(body) ? "\r\n" : "\n";

  if (!range.exists) {
    // A leading `---` that never closes is ambiguous; do not guess.
    if (/^---[ \t]*(\r?\n|$)/.test(body)) return { text, edit: "skipped" };
    return { text: `${bom}---${fileEol}${RESUBMIT_KEY}: true${fileEol}---${fileEol}${body}`, edit: "added" };
  }

  const block = body.slice(range.from, range.to);
  const eol = block.includes("\r\n") || body.slice(0, range.from).includes("\r\n") ? "\r\n" : "\n";
  const lines = block.split(/(?<=\n)/); // keep each line's ending

  const topLevel: number[] = [];
  let nested = false;
  const { continuation: multiline, unbalanced } = scanMultilineValues(lines);
  if (unbalanced) return { text, edit: "skipped" }; // frontmatter not understood; do not guess
  lines.forEach((line, index) => {
    if (multiline[index]) return; // inside a multi-line value: not a key
    if (/^signals_resubmit[ \t]*:/.test(line)) topLevel.push(index);
    else if (/^[ \t]+signals_resubmit[ \t]*:/.test(line)) nested = true;
  });
  if (topLevel.length > 1 || (topLevel.length === 0 && nested)) return { text, edit: "skipped" };

  if (topLevel.length === 1) {
    const index = topLevel[0];
    const line = lines[index];
    const match = KEY_LINE.exec(line.replace(/\r?\n$/, ""));
    if (!match) return { text, edit: "skipped" };
    const rawValue = match[1];
    if (BLOCK_SCALAR.test(rawValue.trim())) return { text, edit: "skipped" };
    if (multiline[index + 1]) return { text, edit: "skipped" }; // quoted value spans lines
    // A following indented line means a multi-line value.
    const next = lines[index + 1];
    if (next !== undefined && /^[ \t]+\S/.test(next) && rawValue.trim().replace(/#.*$/, "") === "") {
      return { text, edit: "skipped" };
    }
    if (lineIsFlagged(rawValue)) return { text, edit: "unchanged" };
    const ending = /\r\n$/.test(line) ? "\r\n" : /\n$/.test(line) ? "\n" : "";
    const commentMatch = /\s+#.*$/.exec(rawValue);
    const comment = commentMatch ? commentMatch[0] : "";
    const leading = /^[ \t]*/.exec(rawValue)?.[0] ?? "";
    const keyText = line.slice(0, line.length - rawValue.length - ending.length);
    lines[index] = `${keyText}${leading === "" ? " " : leading}true${comment}${ending}`;
    return { text: bom + body.slice(0, range.from) + lines.join("") + body.slice(range.to), edit: "updated" };
  }

  // Insert a new line right before the closing `---`.
  let insert = `${RESUBMIT_KEY}: true${eol}`;
  const before = body.slice(0, range.to);
  if (before.length > 0 && !before.endsWith("\n")) insert = `${eol}${insert}`;
  return { text: bom + before + insert + body.slice(range.to), edit: "added" };
}
