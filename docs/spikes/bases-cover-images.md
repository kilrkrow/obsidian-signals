# Bases cover images (Phase 1 spike)

Yes. Obsidian Bases can show a per-note cover image in Cards view: put an image value on a frontmatter property, then set that property as the view's **Image property**. Officially supported values are a wiki-link to a local attachment (`"[[path/to/file.png]]"`, with no leading `!`), an external URL, or a hex color. This was tested on Obsidian 1.15.1 for Windows (app version shown in the window title of the screenshots below; the installer of that build is 1.15.0). The write-up relies on the current official Cards view documentation, [https://help.obsidian.md/bases/views/cards](https://help.obsidian.md/bases/views/cards), plus the Bases syntax page, [https://help.obsidian.md/bases/syntax](https://help.obsidian.md/bases/syntax), and the Bases introduction, [https://help.obsidian.md/bases](https://help.obsidian.md/bases).

The Phase 1 way to give each Signals video note a thumbnail in a Bases gallery is: keep the collector's existing `thumbnail` frontmatter (already a remote URL) and point a Cards view at `note.thumbnail`, with Image fit **Cover** and a 16:9 landscape aspect (`imageAspectRatio: 0.5625`). No collector change is required.

## What works and what does not

All of the cases below were opened in the demo vault at `test/fixtures/bases-cover-vault/` on Obsidian 1.15.1. The Cards view used `image: note.thumbnail`. Screenshots are under [img/](img/).

### Wiki-link to a local file (works; official)

```yaml
thumbnail: "[[covers/synth-red.png]]"
```

This is the form in the official Cards docs (a link to a local attachment, quoted so YAML keeps the brackets). In the **Gallery** view, `FAKEwiki0001` and `FAKEwiki0002` show the generated PNGs as covers.

### Plain relative path, no brackets (works on 1.15.1; not the documented form)

```yaml
thumbnail: covers/synth-red.png
```

`FAKEpath0001` shows the same `synth-red.png` cover as the wiki-link note. Official docs only list the wiki-link form for local files. A wiki-link is still the shape to prefer when the file lives in the vault, because it is what the docs specify and it resolves like other Obsidian links.

### Embed syntax `![[...]]` (does not work)

```yaml
thumbnail: "![[covers/synth-red.png]]"
```

`FAKEembd0001` reserves a blank cover area. The leading `!` is the usual "embed this" marker in note bodies; it is not a valid Image property value.

### Image only in the note body (does not work)

`FAKEbody0001` has no `thumbnail` property and embeds `![[covers/synth-red.png]]` only in the body. The card cover is blank. A body image is not enough; the Image property must be set.

### Remote URL (works)

```yaml
thumbnail: https://placehold.co/320x180/1a365d/e2e8f0/png?text=SYNTH-URL
```

`FAKEurl00001` shows the remote PNG as the cover (the "SYNTH-URL" placeholder). Official docs list "An external link (URL)" as a supported Image property value. This is the same category of value the Signals collector already writes, typically `https://i.ytimg.com/vi/<id>/hqdefault.jpg` or the thumbnail URL returned by yt-dlp. A live fetch from `i.ytimg.com` was **not tested** (this spike made no YouTube calls). A public placeholder URL was used instead. Forum reports from the 1.9 era said some URLs that contain parentheses failed to render as card covers; a typical `i.ytimg.com` thumbnail path has no parentheses. Remote covers also need a network, so they will be blank offline.

### Hex color (works; official)

```yaml
thumbnail: "#2b6cb0"
```

`FAKEhex00001` shows a solid color block as the cover, as documented.

### Empty cover (blank reserved area)

`FAKEempty001` has no `thumbnail` property. The card still appears in the gallery, with a blank block the same size as the other covers. The empty slot is not omitted.

## Sizing and aspect

Cards view settings, from the official docs and as confirmed in this vault:

- **Card size** (`cardSize` in the `.base` file) is the width of each card. The demo uses `200`.
- **Image fit** (`imageFit`): **Cover** fills the cover box and crops overflow; **Contain** scales the whole image to fit and does not crop (unused space is letterboxed). The official default, and the value you get if `imageFit` is omitted, is Cover.
- **Image aspect ratio** (`imageAspectRatio`) sets the height of the cover box. The official default is 1:1 (square). In the `.base` file the number is **height / width**: `1` is square, `0.5625` is 16:9 landscape, and `1.777` produces a tall portrait box (a 16:9 image is then cropped on the sides under Cover). YouTube thumbnails are 16:9, so use `0.5625`.

The demo includes `covers/synth-wide.png` (wider than 16:9) on `FAKEwiki0002` so the two fits are easy to tell apart: under Cover the left and right edges are cropped; under Contain the full image is visible with empty bars above and below. A 16:9 image in a 16:9 box looks almost the same in both fits.

![Cards view, Image fit Cover, including the empty-cover note](img/cards-gallery-cover.png)

![The same notes with Image fit Contain. The wide PNG is letterboxed.](img/cards-gallery-contain.png)

## Mobile

**Not tested.** No mobile Obsidian session was used. The official Cards documentation does not describe a mobile-only limit on cover images. The Views page notes that on phones, some toolbar items live under a **Display** menu. Signals itself is desktop-only (`isDesktopOnly`), so a Signals gallery in Bases is still a desktop feature even if Bases covers work on mobile.

## Recommended frontmatter for Signals notes

Keep using the existing `thumbnail` property and store a remote thumbnail URL, which is what the collector already writes today (see `collector/youtube_inbox/notes.py`: the `thumbnail` frontmatter field, falling back in the note body to `https://i.ytimg.com/vi/<id>/hqdefault.jpg`).

```yaml
type: youtube
id: <video id>
title: "<title>"
thumbnail: https://i.ytimg.com/vi/<video id>/hqdefault.jpg
```

The collector would need to write **nothing extra** for Phase 1. A vault-level `.base` file (not shipped in this PR) would filter `note.type == "youtube"` (or `file.inFolder("Machine/Reference/YouTube")`), use a Cards view, set **Image property** to `thumbnail` (`image: note.thumbnail`), Image fit Cover, and `imageAspectRatio: 0.5625`.

A later optional improvement, not done here, is to download the thumbnail into the vault and write a wiki-link instead, so the gallery works offline:

```yaml
thumbnail: "[[Machine/Reference/YouTube/covers/<video id>.jpg]]"
```

Do not write `![[...]]` into the property, and do not rely on a body embed alone.

## How to open the demo vault

The demo is `test/fixtures/bases-cover-vault/`. It is synthetic only (`FAKE...` ids, `example.invalid` URLs, generated PNGs). It is not a real vault.

1. In Obsidian desktop, choose **Open folder as vault** and select `test/fixtures/bases-cover-vault`.
2. If prompted, trust the vault. Leave community plugins off.
3. Enable the **Bases** core plugin if it is not already on (Settings > Core plugins).
4. Open `video-covers.base`. **Gallery** is Cards with Image fit Cover; **Gallery contain** is the same notes with Contain.

A `.obsidian/` folder may be created when you open the folder. Do not commit it; a `.gitignore` in the demo folder ignores it.
