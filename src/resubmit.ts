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

/**
 * Backup copies an external process may leave next to a note: exactly `<name>.prev.md` or
 * `<name>.prev-<YYYY-MM-DD-HHMM>.md` (case-insensitive). `<name>` is not empty. Names such as
 * `<id>.preview.md` or `x.prevx.md` are not backup copies.
 */
const PREV_BACKUP = /^(?!\.prev).+\.prev(?:-\d{4}-\d{2}-\d{2}-\d{4})?\.md$/i;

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

/**
 * Queued means the value is the boolean `true`, or the string `"true"` (any case, so a quoted
 * `"true"` / `'true'` counts). This follows YAML 1.2 / Obsidian: unquoted `yes` and `on` are
 * strings, not booleans. Everything else (missing, `false`, `"false"`, `yes`, `on`) is not
 * queued. The write check (`flagValueIsTrue`) uses this same rule.
 */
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
 * A mapping key at the start of a line: double-quoted, single-quoted or plain.
 * Group 1: double-quoted content, group 2: single-quoted content, group 3: plain key,
 * group 4: raw value after the colon.
 */
const KEY_AT_LINE =
  /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s"'#?:,\[\]{}&*!|>%@`-][^:]*?|[^\s"'#?:,\[\]{}&*!|>%@`-]))[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/;

interface KeyEntry {
  key: string;
  line: number;
  indent: number;
  /** Raw value text on the key line (after the colon), trimmed. */
  value: string;
  /** The value continues on later indented lines (plain, quoted, block or flow). */
  spansLines: boolean;
}

interface Analysis {
  top: KeyEntry[];
  /** Not a plain block mapping of simple keys: root flow collection, root sequence, explicit keys, unbalanced quotes or brackets. */
  unsupported: boolean;
}

function decodeKey(m: RegExpExecArray): string {
  if (m[1] !== undefined) {
    try {
      return JSON.parse(`"${m[1]}"`) as string;
    } catch {
      return m[1];
    }
  }
  if (m[2] !== undefined) return m[2].replace(/''/g, "'");
  return (m[3] ?? "").trim();
}

function stripEnding(line: string): string {
  return line.replace(/\r?\n$/, "");
}

function indentOf(text: string): number {
  return /^[ \t]*/.exec(text)?.[0].length ?? 0;
}

/**
 * Splits frontmatter lines into top-level mapping entries. Lines that continue a multi-line
 * value (block scalars, quoted scalars, flow collections and plain scalars that run on over
 * indented lines) are attached to the entry above and never read as keys. `unsupported` is set
 * for frontmatter the line edit does not understand, so the writer can refuse instead of
 * guessing.
 */
function analyzeFrontmatter(lines: string[]): Analysis {
  const top: KeyEntry[] = [];
  let unsupported = false;

  let blockIndent: number | null = null;
  let quote: '"' | "'" | null = null;
  let flowDepth = 0;
  let open: KeyEntry | null = null; // entry that later indented lines may belong to

  const attach = (index: number, entry: KeyEntry | null) => {
    // `index` continues the value of `entry`.
    if (entry) {
      entry.spansLines = true;
    }
  };

  lines.forEach((raw, index) => {
    const text = stripEnding(raw);
    const trimmed = text.trim();

    if (quote) {
      attach(index, open);
      const closed = quoteClosedAt(text, quote, 0);
      if (closed >= 0) {
        quote = null;
        const scan = scanFlowAndQuotes(text, closed);
        flowDepth += scan.delta;
        quote = scan.quote;
      }
      return;
    }
    const indent = indentOf(text);
    if (blockIndent !== null) {
      if (trimmed === "" || indent > blockIndent) {
        attach(index, open);
        return;
      }
      blockIndent = null;
    }
    if (flowDepth > 0) {
      attach(index, open);
      const scan = scanFlowAndQuotes(text, 0);
      flowDepth += scan.delta;
      quote = scan.quote;
      if (flowDepth < 0) unsupported = true;
      return;
    }
    if (trimmed === "" || /^#/.test(trimmed)) {
      // Blank and comment lines stay with the entry above until a later line decides.
      return;
    }
    if (trimmed === "---" || trimmed === "...") {
      unsupported = true; // document markers inside frontmatter
      return;
    }

    if (indent === 0 && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
      unsupported = true; // root flow collection
      return;
    }
    if (/^-(?:[ \t]|$)/.test(trimmed)) {
      if (indent === 0 && top.length === 0) unsupported = true; // root sequence
      else attach(index, open); // sequence value of the entry above
      return;
    }
    if (/^\?(?:[ \t]|$)/.test(trimmed) || trimmed.startsWith("%")) {
      unsupported = true;
      return;
    }

    const m = KEY_AT_LINE.exec(text.slice(indent));
    if (!m) {
      unsupported = true; // a line that is not a key and not a continuation
      return;
    }
    // A plain key containing ": " (e.g. `id: a: b`) is invalid YAML.
    if (m[3] !== undefined && /:(?:[ \t]|$)/.test(m[3])) unsupported = true;
    const key = decodeKey(m);
    if (indent > 0) {
      // An indented mapping under the entry above.
      // If the entry above had a non-empty plain scalar, an indented line continues it; but a
      // nested mapping is also indented. Either way the entry above spans lines.
      if (open && open.indent < indent) {
        open.spansLines = true;
      }
      const nested: KeyEntry = { key, line: index, indent, value: (m[4] ?? "").trim(), spansLines: false };
      open = nested;
      const v = nested.value;
      if (BLOCK_SCALAR.test(v)) {
        blockIndent = indent;
        return;
      }
      const scan = scanFlowAndQuotes(text, indent + keyTokenLength(text, indent) + 1);
      flowDepth += scan.delta;
      quote = scan.quote;
      return;
    }

    const entry: KeyEntry = { key, line: index, indent, value: (m[4] ?? "").trim(), spansLines: false };
    top.push(entry);
    open = entry;
    if (BLOCK_SCALAR.test(entry.value)) {
      blockIndent = indent;
      return;
    }
    const scan = scanFlowAndQuotes(text, indent + keyTokenLength(text, indent) + 1);
    flowDepth += scan.delta;
    quote = scan.quote;
  });
  if (quote !== null || flowDepth !== 0) unsupported = true;
  return { top, unsupported };
}

/** Length of the key token (including quotes) that starts at `indent`. */
function keyTokenLength(text: string, indent: number): number {
  const rest = text.slice(indent);
  const q = rest[0];
  if (q === '"' || q === "'") {
    const closed = quoteClosedAt(rest, q, 1);
    return closed < 0 ? rest.length : closed;
  }
  const colon = rest.search(/:(?:[ \t]|$)/);
  return colon < 0 ? rest.length : colon;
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

/**
 * True when a flag value written on its key line reads as queued, with the same rule as
 * `isResubmitFlagged`: unquoted `true` / `True` / `TRUE` (YAML 1.2 booleans) or a quoted
 * string `"true"` / `'true'` (any case). `yes`, `on`, `false` and anything else are not queued.
 */
function flagValueIsTrue(rawValue: string): boolean {
  const value = stripComment(rawValue).trim();
  if (value === "true" || value === "True" || value === "TRUE") return true;
  const quoted = /^"([^"]*)"$/.exec(value) ?? /^'((?:[^']|'')*)'$/.exec(value);
  if (quoted) return quoted[1].replace(/''/g, "'").trim().toLowerCase() === "true";
  return false;
}

/** Removes a trailing ` # comment` from a raw value (a `#` inside quotes is kept). */
function stripComment(rawValue: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < rawValue.length; i++) {
    const ch = rawValue[i];
    if (quote) {
      if (quote === '"' && ch === "\\") i++;
      else if (ch === quote) {
        if (quote === "'" && rawValue[i + 1] === "'") i++;
        else quote = null;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && rawValue.slice(0, i).trim() === "") {
      quote = ch;
      continue;
    }
    if (ch === "#" && i > 0 && /\s/.test(rawValue[i - 1])) return rawValue.slice(0, i);
  }
  return rawValue;
}

/**
 * True when the value on the key line can be replaced by `true`: it is a single-line scalar
 * (plain, quoted, anchored, or a flow collection closed on the same line). Block scalar
 * indicators (`|`, `>`) are refused because their content is on later lines.
 */
function isReplaceableScalar(value: string): boolean {
  const v = stripComment(value).trim();
  if (BLOCK_SCALAR.test(v)) return false;
  if (v.startsWith("|") || v.startsWith(">")) return false;
  return true;
}

/**
 * Returns `text` with top-level `signals_resubmit: true` in its frontmatter, changing as few
 * bytes as possible: one inserted line, or the value on the existing key line (quoted keys
 * `"signals_resubmit"` / `'signals_resubmit'` included). Every other byte (other properties,
 * quoting, list style, line endings, body) is kept as is.
 *
 * It refuses (returns the input, `edit: "skipped"`) when a line edit could produce invalid or
 * ambiguous YAML or a wrong "queued" result:
 * - the file starts with blank lines or spaces before `---` (Obsidian sees no frontmatter there);
 * - the frontmatter is a root flow collection (`{...}`) or root sequence, or has unbalanced
 *   quotes or brackets;
 * - the key is nested or appears more than once;
 * - the key's value is a block scalar, a flow collection, or a scalar that continues on later
 *   indented lines.
 * The caller verifies the result (see `verifyFlaggedText`) before it is returned.
 */
function editResubmitFlag(text: string): FlagResult {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = text.slice(bom.length);
  const range = frontmatterRange(body);
  const fileEol = /\r\n/.test(body) && !/(^|[^\r])\n/.test(body) ? "\r\n" : "\n";

  if (!range.exists) {
    // No frontmatter as Obsidian sees it. Adding a block is only safe when the note does not
    // already start with something that looks like frontmatter (blank lines or spaces before
    // `---`, `---` with trailing spaces, or an opening `---` that never closes).
    if (/^[ \t\r\n]*---/.test(body)) return { text, edit: "skipped" };
    return { text: `${bom}---${fileEol}${RESUBMIT_KEY}: true${fileEol}---${fileEol}${body}`, edit: "added" };
  }

  const block = body.slice(range.from, range.to);
  const eol = block.includes("\r\n") || body.slice(0, range.from).includes("\r\n") ? "\r\n" : "\n";
  const lines = block.split(/(?<=\n)/); // keep each line's ending

  const analysis = analyzeFrontmatter(lines);
  if (analysis.unsupported) return { text, edit: "skipped" };
  const flagEntries = analysis.top.filter((entry) => entry.key === RESUBMIT_KEY);
  if (flagEntries.length > 1) return { text, edit: "skipped" };
  // A nested `signals_resubmit` under another key is a different key; a new top-level flag is fine.

  if (flagEntries.length === 1) {
    const entry = flagEntries[0];
    if (entry.spansLines) return { text, edit: "skipped" }; // value continues on later lines
    if (!isReplaceableScalar(entry.value)) return { text, edit: "skipped" };
    if (flagValueIsTrue(entry.value)) return { text, edit: "unchanged" };
    const line = lines[entry.line];
    const ending = /\r\n$/.test(line) ? "\r\n" : /\n$/.test(line) ? "\n" : "";
    const content = line.slice(0, line.length - ending.length);
    const colon = keyColonIndex(content);
    if (colon < 0) return { text, edit: "skipped" };
    const afterColon = content.slice(colon + 1);
    const leading = /^[ \t]*/.exec(afterColon)?.[0] ?? "";
    const rest = afterColon.slice(leading.length);
    const valueEnd = stripComment(rest).replace(/[ \t]+$/, "").length;
    const tail = rest.slice(valueEnd); // whitespace before a comment, plus the comment
    lines[entry.line] = `${content.slice(0, colon + 1)}${leading === "" ? " " : leading}true${tail}${ending}`;
    return { text: bom + body.slice(0, range.from) + lines.join("") + body.slice(range.to), edit: "updated" };
  }

  // Insert a new line right before the closing `---`.
  let insert = `${RESUBMIT_KEY}: true${eol}`;
  const before = body.slice(0, range.to);
  if (before.length > 0 && !before.endsWith("\n")) insert = `${eol}${insert}`;
  return { text: bom + before + insert + body.slice(range.to), edit: "added" };
}

/** Index of the `:` that ends the key token on a key line. */
function keyColonIndex(content: string): number {
  const indent = indentOf(content);
  const len = keyTokenLength(content, indent);
  const idx = content.indexOf(":", indent + len);
  return idx;
}

/**
 * Sets top-level `signals_resubmit: true` with a minimal line edit, then verifies the result
 * (`verifyFlaggedText`). If the edit changed the text but the result is not a frontmatter that
 * reads as queued, the original text is returned with `edit: "skipped"` (rollback), so the
 * plugin never reports "Queued" for a note that is not queued.
 */
export function setResubmitFlag(text: string): FlagResult {
  const result = editResubmitFlag(text);
  if (result.edit === "skipped") return result;
  if (!originalFrontmatterOk(text)) return { text, edit: "skipped" };
  if (!verifyFlaggedText(result.text)) return { text, edit: "skipped" };
  return result;
}

// ---------------------------------------------------------------------------
// Post-edit verification
// ---------------------------------------------------------------------------

export interface FrontmatterParse {
  /** True when the frontmatter is valid YAML and a mapping (an empty block counts as {}). */
  ok: boolean;
  value: Record<string, unknown>;
}

/** A YAML parser with Obsidian semantics (YAML 1.2, duplicate keys are errors). */
export type YamlParser = (yaml: string) => FrontmatterParse;

/**
 * The parser used to check the note before and after an edit. The plugin sets Obsidian's
 * `parseYaml` (see resubmit-ui.ts). Without one, only the line analysis is used.
 */
let yamlParser: YamlParser | null = null;

export function setYamlParser(parser: YamlParser | null): void {
  yamlParser = parser;
}

/**
 * True when the note has a frontmatter block that parses (when a YAML parser is set) and reads
 * as queued under the same rule as the readers (`isResubmitFlagged`), with exactly one top-level
 * `signals_resubmit` key whose value does not continue on later lines.
 */
export function verifyFlaggedText(text: string): boolean {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const range = frontmatterRange(body);
  if (!range.exists) return false;
  const block = body.slice(range.from, range.to);
  const analysis = analyzeFrontmatter(block.split(/(?<=\n)/));
  if (analysis.unsupported) return false;
  const flags = analysis.top.filter((entry) => entry.key === RESUBMIT_KEY);
  if (flags.length !== 1 || flags[0].spansLines) return false;
  if (yamlParser) {
    const parsed = yamlParser(block);
    return parsed.ok && isResubmitFlagged(parsed.value);
  }
  return flagValueIsTrue(flags[0].value);
}

/** True when the note's existing frontmatter parses as a YAML mapping (always true without a parser). */
function originalFrontmatterOk(text: string): boolean {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const range = frontmatterRange(body);
  if (!range.exists || !yamlParser) return true;
  return yamlParser(body.slice(range.from, range.to)).ok;
}
