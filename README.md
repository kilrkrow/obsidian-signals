# Signals

Signals is a desktop-only Obsidian plugin. Drop or paste a YouTube link into
the Signals pane, and it runs the local collector (`python -m youtube_inbox
ingest <url>`). The collector writes one note per video (metadata,
description, links, chapters and transcript) and pins a deduplicated
thumbnail under `## Captured` in today's daily note. Each drop shows as
captured, partial (no transcript), or failed. Signals coordinates the
capture; playback, transcript panels and metadata templates are left to other
plugins.

## Prerequisites

- Obsidian desktop 1.7.0 or newer (`minAppVersion`). Mobile is not supported
  (`isDesktopOnly: true`).
- Python 3.11 or newer, with this repo's collector available in one of two
  ways:
  - `pip install -e collector/` (recommended), or
  - `collector/` on `PYTHONPATH`, or set the plugin's **Repo root** setting
    to the `collector/` folder (the plugin runs Python from that folder).
- Python packages (installed by `pip install -e collector/`):
  - `yt-dlp` (video metadata and captions)
  - `tzdata` (time zone data, needed on Windows)

## Manual install

1. Build the plugin (`npm ci`, then `npm run build`), or download `main.js`,
   `manifest.json` and `styles.css` from a release.
2. Copy those three files into `<your vault>/.obsidian/plugins/signals/`.
3. In Obsidian, open Settings > Community plugins, then enable **Signals**.
4. Install the collector (see Prerequisites).
5. Open the pane with the radio ribbon icon or the command
   **Signals: Open signals**.

Developers can set `SIGNALS_DEV_VAULT` to a vault folder before
`npm run build`; the build then copies the three files into
`<SIGNALS_DEV_VAULT>/.obsidian/plugins/signals/`. Without it, the build only
writes `main.js` in the repo.

### Migrating from the old `shineup-signals` folder

The plugin id is now `signals`. You can disable the old `shineup-signals`
plugin and delete its folder by hand. Settings do not carry over.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Python | blank | Collector interpreter. Blank uses `<repo root>/.venv/Scripts/python.exe` or `<repo root>/.venv/bin/python` if present, else `python`. |
| Caption browser | `firefox` | Browser whose YouTube cookies yt-dlp may use to fetch captions when anonymous captions are rate-limited. |
| Repo root | blank | Folder the collector runs from (it must contain `youtube_inbox`, for example this repo's `collector/`). Blank uses the parent folder of the vault. |
| Enable resubmit for AI summary | off | Opt-in. See [Resubmit for AI summary](#resubmit-for-ai-summary-opt-in). |
| Notes folder | `Machine/Reference/YouTube/` | Folder the Signals pane grid lists, while the resubmit feature is on. |
| Resubmit webhook URL | blank | Optional `https://` URL of an external watcher/automation endpoint. One network call is made only on Resubmit, and only if a webhook key is set too. Other URLs are rejected with an inline message. |
| Webhook key | blank | Optional key sent as `Authorization: Bearer <key>`. Masked input. |

Signals ships no default hotkeys; bind its command under Settings > Hotkeys.
The settings tab and the pane show the plugin version (`Signals <version>`).

### Collector environment variables

| Variable | Default | Purpose |
|---|---|---|
| `SIGNALS_VAULT` | `<collector>/vault` | Vault to write into. The plugin always sets it to the open vault. |
| `SIGNALS_YT_COOKIES_BROWSER` | tries `firefox`, `edge`, `chrome` | Browser cookies for captions. The plugin sets it from **Caption browser**. |
| `SIGNALS_TZ` | system time zone | IANA time zone (for example `Europe/Berlin`) used to pick "today" for daily notes and run records. |
| `SIGNALS_SUMMARY_MODEL` | `gemma4:e4b` | Local Ollama model for the optional summary (see below). |

### What the collector writes (relative to the vault)

- `Machine/Reference/YouTube/<video id>.md`: the video note. Re-ingesting
  keeps your `## My notes` section.
- `Human/Daily/<YYYY-MM-DD>.md` and `Machine/Daily/<YYYY-MM-DD>.md`: a
  thumbnail pin under `## Captured` (one per video, newest first).
- `Machine/Runs/<YYYY-MM-DD>/...-youtube-inbox-<id>-<run>.md`: a run record.

## Resubmit for AI summary (opt-in)

Off by default. Turn it on with **Enable resubmit for AI summary** in
Settings > Signals.

When it is on, Signals lets you queue a YouTube note so that an external
process (for example a scheduled script) can re-collect it, for example when
the note landed without captions or a summary. Signals only sets a
frontmatter flag. It does not contact YouTube, poll any playlist, or run the
external process.

**Ways to queue a note**

- The command **Signals: Resubmit for AI summary** (no default hotkey). It is
  listed only while a Signals YouTube note is active.
- A **Resubmit for AI summary** button at the top of a Signals YouTube note,
  below the title and properties, in Reading view and Live Preview. After you
  click it, the button reads `Queued...` and is disabled. When the external
  process clears the flag, the button goes back to `Resubmit for AI summary`
  without reopening the note.

**Signals YouTube note**: a markdown note whose `id` frontmatter field is an
11-character YouTube id, or, when there is no `id`, whose file name is one.
The `type` field is not checked. Backup copies named `<id>.prev.md` or
`<id>.prev-<YYYY-MM-DD-HHMM>.md` are never treated as Signals YouTube notes and are not
listed in the Signals pane grid. Only these two exact forms count as backup
copies (`<id>.preview.md` is a normal note). Prev copies are always hidden
from the grid, the badge, the command and the button, even when the resubmit
feature is off.

**Frontmatter contract**

| Field | Written by | Meaning |
|---|---|---|
| `signals_resubmit` | Signals sets `true`; the external process sets `false` or removes it | `true` means "queued". Signals reads boolean `true` and the string `"true"` (any case) as queued. |
| `signals_status` | external process (optional) | `ok`, `no-transcript` or `no-transcript-final`. When present, `no-transcript` and `no-transcript-final` show a `no transcript` pill on the grid card, and `no-transcript-final` makes the note button read `No transcript (gave up)`. |
| `signals_reprocessed_at` | external process (optional) | UTC ISO stamp of the last resubmit. Signals does not use it. |
| `signals_resubmit_attempts` | external process only | Attempt counter. Signals never reads it for any decision and never writes it. |

Pill priority on a grid card: `queued` wins over `no transcript`, which wins
over the card's normal `collection_status` pill (`captured`, `partial`,
`failed`). The queued state comes only from the frontmatter. There is no
timer or expiry, so a note stays queued until the external process clears the
flag, even if that takes hours.

**What the write changes**

Setting the flag edits the note text directly. It inserts one line
`signals_resubmit: true` at the end of the frontmatter. If the key already
exists, it changes the value on that key line instead. A key written in
quotes (`"signals_resubmit"` or `'signals_resubmit'`) is recognised too. Every
other byte stays as it was, including other properties, quoting, list style,
line endings and the body. Lines inside a multi-line value of another key
(quoted, block or flow) are never mistaken for the key.

Before writing, Signals checks the result with Obsidian's YAML parser (YAML 1.2, the
same rules Obsidian uses): the frontmatter must parse, and
`signals_resubmit` must read as `true`. If the check fails, or the existing
frontmatter does not parse, nothing is written and a notice says so. Signals
also refuses, with the same notice, when:

- the file starts with blank lines or spaces before `---` (Obsidian sees no
  frontmatter there);
- the frontmatter is a flow map (`{...}`) or a list at the root;
- the key appears more than once at the top level;
- the key's own value is a block scalar (`|`, `>`) or continues on later
  indented lines.

A nested `signals_resubmit` under another key is a different key. Signals
adds a new top-level `signals_resubmit: true` and leaves the nested one as it
was.

`signals_resubmit: yes` and `on` are strings in YAML 1.2, not booleans, so
they are not queued. Signals replaces them with `true`.

## Network use

Signals makes network calls only in these cases:

- **Thumbnails**: the Signals pane loads video thumbnails from `i.ytimg.com`.
- **Collector**: when you drop a link, the local collector (through `yt-dlp`)
  contacts YouTube for video metadata and captions.
- **Resubmit webhook (optional, off by default)**: when "Resubmit for AI
  summary" sets `signals_resubmit: true` on a note (command or note button),
  and both **Resubmit webhook URL** and **Webhook key** are filled in, Signals
  sends one `POST` request to that URL. This lets an external
  watcher/automation endpoint redo the note right away instead of waiting for
  its next scheduled check. The request has the header
  `Authorization: Bearer <key>` and the JSON body
  `{"source":"obsidian-signals","flagged":["<videoId>"]}`. `videoId` is the
  note's `id` frontmatter, or the file name without `.md`.

The webhook is off unless both settings are filled. The URL must use `https`.
The call is fire-and-forget: it never delays the flag write and never undoes
it. On success, a notice says `Signals: resubmit sent`. Otherwise a notice
says `Signals: webhook failed (<status>), the flag is still set; the watcher
will pick it up`. The key is stored in the plugin's `data.json` in the vault.
The console only shows the videoId and the status code.

## Privacy

- Signals has no server. The plugin only starts the local collector and
  shows thumbnails from `i.ytimg.com`.
- The collector contacts YouTube (through `yt-dlp`) for the links you submit:
  video metadata and captions.
- To get captions when anonymous requests are blocked, `yt-dlp` can read
  YouTube cookies from a local browser profile (Caption browser setting).
  The cookies stay on your machine and are only sent to YouTube.
- The collector tries a summary through a local Ollama server at
  `127.0.0.1:11434`. If none is running, the note says "No AI summary yet".
  Nothing is sent to a cloud AI service.
- Notes are written only inside your vault.

## Supported OS

- Windows: primary and tested.
- macOS and Linux: expected to work, untested. Paths and the Python command
  are configurable.

## Development

- Plugin: `npm ci`, `npm run build`, `npm test`.
- Collector: `pip install -e collector/`, then `pytest collector/tests`.
- `test/fixtures/fake_youtube_inbox/` is a fake collector for tests and live
  checks: point **Repo root** at it, and it runs the real collector code with
  fixture metadata instead of contacting YouTube. `SIGNALS_FAKE_MODE`
  (`ok`, `fail`, `none`, `hang`) picks the outcome.
- CI runs both on every push and pull request.

## License

MIT. Copyright (c) 2026 kilrkrow. See [LICENSE](LICENSE).
