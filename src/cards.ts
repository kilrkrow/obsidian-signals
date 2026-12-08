// Node runs the tests with type stripping, which needs the explicit .ts extension.
// @ts-expect-error TS5097: esbuild resolves this import when bundling the plugin.
import { isPrevBackup, isResubmitFlagged, normalizeNotesFolder, readSignalsStatus, type SignalsStatus } from "./resubmit.ts";

export interface VideoCard {
  id: string;
  title: string;
  author: string;
  status: string;
  collectedAt: string;
  path: string;
  /** `signals_resubmit` read as flagged (boolean true or the string "true", any case). */
  resubmit: boolean;
  /** Optional `signals_status` written by an external process ("" when missing or unknown). */
  signalsStatus: SignalsStatus;
}

export function parseFrontmatter(text: string): Record<string, string> {
  if (!text.startsWith("---")) return {};
  // `\r?` so a CRLF note (for example from a Windows checkout) ends at its closing `---`.
  const end = text.search(/\r?\n---/);
  if (end < 0) return {};
  const out: Record<string, string> = {};
  for (const line of text.slice(4, end).split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        /* keep the raw scalar */
      }
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      // Single-quoted YAML scalar: '' is an escaped quote.
      value = value.slice(1, -1).replace(/''/g, "'");
    }
    out[match[1]] = value;
  }
  return out;
}

/**
 * Grid membership: markdown notes in the notes folder, excluding backup copies that an
 * external process may leave (`<id>.prev.md`, `<id>.prev-<stamp>.md`).
 */
export function isGridNote(path: string, notesFolder: string): boolean {
  const folder = normalizeNotesFolder(notesFolder);
  return path.startsWith(folder) && path.toLowerCase().endsWith(".md") && !isPrevBackup(path);
}

export function cardFromNote(path: string, text: string): VideoCard {
  const meta = parseFrontmatter(text);
  const id = meta.id || path.replace(/^.*\//, "").replace(/\.md$/, "");
  return {
    id,
    title: meta.title || id,
    author: meta.author || "",
    status: meta.collection_status || "ok",
    collectedAt: meta.collected_at || "",
    path,
    resubmit: isResubmitFlagged(meta),
    signalsStatus: readSignalsStatus(meta),
  };
}

export function sortCards(cards: VideoCard[]): VideoCard[] {
  return [...cards].sort((a, b) => b.collectedAt.localeCompare(a.collectedAt) || a.title.localeCompare(b.title));
}

const ID_RE = /(?:v=|youtu\.be\/|\/shorts\/|\/embed\/|\/vi\/|\/vi_webp\/)([A-Za-z0-9_-]{11})/;

export function youtubeIdFromDrop(raw: string): string | null {
  const match = ID_RE.exec(raw || "");
  return match ? match[1] : null;
}

export function pillLabel(status: string): string {
  if (status === "ok") return "captured";
  if (status === "partial") return "partial";
  if (status === "failed") return "failed";
  if (status === "capturing") return "capturing";
  if (status === "queued") return "queued";
  return status || "captured";
}
