import { MarkdownView, Notice, parseYaml, TFile, type App } from "obsidian";
import {
  BUTTON_LABEL_IDLE,
  buttonState,
  isPrevBackup,
  isSignalsYoutubeNote,
  setResubmitFlag,
  setYamlParser,
  type ButtonState,
  type FrontmatterParse,
} from "./resubmit";

/**
 * Uses Obsidian's own YAML parser (`parseYaml`, the `yaml` package with YAML 1.2 semantics) to
 * check the frontmatter before and after a flag edit. If this Obsidian build has no `parseYaml`,
 * the line analysis alone is used.
 */
export function installObsidianYamlParser(): void {
  const parser = parseYaml as typeof parseYaml | undefined;
  if (typeof parser !== "function") {
    setYamlParser(null);
    return;
  }
  setYamlParser((yaml: string): FrontmatterParse => {
    try {
      const value: unknown = parser(yaml);
      if (value === null || value === undefined) return { ok: true, value: {} };
      if (typeof value !== "object" || Array.isArray(value)) return { ok: false, value: {} };
      return { ok: true, value: value as Record<string, unknown> };
    } catch {
      return { ok: false, value: {} };
    }
  });
}

export const BAR_CLASS = "signals-resubmit-bar";
export const BUTTON_CLASS = "signals-resubmit-button";

export const NOTICE_QUEUED = "Queued for AI summary (signals_resubmit: true).";
export const NOTICE_ALREADY = "Already queued for AI summary.";
export const NOTICE_NOT_YOUTUBE = "Not a Signals YouTube note.";
export const NOTICE_FAILED = "Could not set signals_resubmit on this note. Check the note's properties (frontmatter) and try again.";
export const NOTICE_DISABLED = "Resubmit for AI summary is off. Turn it on in Settings > Signals.";

/** Reads a note's parsed frontmatter from the metadata cache. */
export function cachedFrontmatter(app: App, file: TFile): Record<string, unknown> | null {
  return app.metadataCache.getFileCache(file)?.frontmatter ?? null;
}

function noteRef(file: TFile): { path: string; basename: string } {
  return { path: file.path, basename: file.name };
}

export function isEligibleNote(app: App, file: TFile | null): file is TFile {
  if (!file || file.extension !== "md") return false;
  if (isPrevBackup(file.name)) return false;
  return isSignalsYoutubeNote(noteRef(file), cachedFrontmatter(app, file));
}

export type ResubmitOutcome = "queued" | "already-queued" | "not-youtube" | "failed";

/**
 * The single write path for the flag, shared by the command and the note button.
 * Uses vault.process (an atomic read-modify-write) with a line-level text edit, so every
 * other frontmatter byte and the body stay exactly as they were.
 */
export async function queueResubmit(app: App, file: TFile | null): Promise<ResubmitOutcome> {
  if (!isEligibleNote(app, file)) return "not-youtube";
  let outcome: ResubmitOutcome = "failed";
  try {
    await app.vault.process(file, (text) => {
      const result = setResubmitFlag(text);
      if (result.edit === "skipped") {
        outcome = "failed";
        return text;
      }
      outcome = result.edit === "unchanged" ? "already-queued" : "queued";
      return result.text;
    });
  } catch (error) {
    console.error("Signals: could not set the resubmit flag", error);
    return "failed";
  }
  return outcome;
}

export function noticeFor(outcome: ResubmitOutcome): string {
  if (outcome === "queued") return NOTICE_QUEUED;
  if (outcome === "already-queued") return NOTICE_ALREADY;
  if (outcome === "not-youtube") return NOTICE_NOT_YOUTUBE;
  return NOTICE_FAILED;
}

function applyState(button: HTMLButtonElement, state: ButtonState): void {
  if (button.textContent !== state.label) button.textContent = state.label;
  button.disabled = state.disabled;
  button.setAttribute("aria-disabled", state.disabled ? "true" : "false");
  button.toggleClass("is-queued", state.queued);
}

/** Called after the note button's flag write succeeded (outcome "queued"). Set by the plugin. */
let flagWrittenHook: ((file: TFile) => void) | null = null;

export function setFlagWrittenHook(hook: ((file: TFile) => void) | null): void {
  flagWrittenHook = hook;
}

function createBar(app: App, file: TFile, enabled: boolean): HTMLElement {
  const bar = document.createElement("div");
  bar.className = BAR_CLASS;
  bar.setAttribute("data-path", file.path);
  const button = bar.createEl("button", { cls: BUTTON_CLASS, attr: { type: "button" } });
  button.addEventListener("click", (event) => {
    event.preventDefault();
    if (button.disabled) return;
    void queueResubmit(app, file).then((outcome) => {
      new Notice(noticeFor(outcome));
      refreshResubmitButtons(app, enabled);
      if (outcome === "queued") flagWrittenHook?.(file);
    });
  });
  applyState(button, buttonState(cachedFrontmatter(app, file)));
  return bar;
}

/**
 * Finds the element that holds a markdown view's inline title and properties, for Reading
 * view (`.markdown-preview-sizer`, header section `.mod-header`) and Live Preview / Source
 * (`.cm-sizer`). Returns where to insert the bar: right after the properties block, or after
 * the inline title, i.e. at the top of the note content.
 */
function insertionPoint(viewEl: HTMLElement): { parent: HTMLElement; before: Node | null } | null {
  const reading = viewEl.querySelector<HTMLElement>(".markdown-preview-view .markdown-preview-sizer");
  if (reading && reading.isShown?.() !== false && reading.offsetParent !== null) {
    const header = reading.querySelector<HTMLElement>(":scope > .mod-header");
    if (header) return { parent: header, before: null };
    return { parent: reading, before: reading.querySelector(":scope > .markdown-preview-pusher")?.nextSibling ?? reading.firstChild };
  }
  const source = viewEl.querySelector<HTMLElement>(".markdown-source-view .cm-sizer");
  if (source) {
    const metadata = source.querySelector<HTMLElement>(":scope > .metadata-container");
    const title = source.querySelector<HTMLElement>(":scope > .inline-title");
    const anchor = metadata ?? title;
    return { parent: source, before: anchor ? anchor.nextSibling : source.firstChild };
  }
  return null;
}

/**
 * Keeps exactly one resubmit bar in each open markdown view that shows an eligible note while
 * the feature is on, and removes bars everywhere else. Safe to call often.
 */
export function refreshResubmitButtons(app: App, enabled: boolean): void {
  app.workspace.iterateAllLeaves((leaf) => {
    const view = leaf.view;
    if (!(view instanceof MarkdownView)) return;
    const root = view.containerEl;
    const file = view.file;
    const want = enabled && isEligibleNote(app, file);
    const bars = Array.from(root.querySelectorAll<HTMLElement>(`.${BAR_CLASS}`));
    if (!want || !file) {
      for (const bar of bars) bar.remove();
      return;
    }
    const spot = insertionPoint(root);
    if (!spot) return;
    let bar = bars.find((candidate) => candidate.getAttribute("data-path") === file.path) ?? null;
    for (const extra of bars) if (extra !== bar) extra.remove();
    if (!bar) bar = createBar(app, file, enabled);
    const anchor = spot.before === bar ? bar.nextSibling : spot.before;
    if (bar.parentElement !== spot.parent || bar.nextSibling !== anchor) {
      spot.parent.insertBefore(bar, anchor);
    }
    const button = bar.querySelector<HTMLButtonElement>(`.${BUTTON_CLASS}`);
    if (button) applyState(button, buttonState(cachedFrontmatter(app, file)));
  });
}

export function removeAllResubmitButtons(root: ParentNode = document): void {
  for (const bar of Array.from(root.querySelectorAll(`.${BAR_CLASS}`))) bar.remove();
}

export { BUTTON_LABEL_IDLE };
