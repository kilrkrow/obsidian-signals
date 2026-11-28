# Bases cover-image demo vault

Throwaway synthetic vault for the Bases cover-image spike. It contains no real video data and no personal Obsidian settings.

## Open as a vault

1. In Obsidian desktop, choose **Open folder as vault** and select this folder (`test/fixtures/bases-cover-vault`).
2. If prompted, trust the vault. Keep community plugins off.
3. Enable the **Bases** core plugin if it is not already on (Settings > Core plugins).
4. Open `video-covers.base`. The **Gallery** view is a Cards layout that uses the `thumbnail` property as the cover image, with image fit Cover and a 16:9 landscape aspect (height/width `0.5625`). Switch to **Gallery contain** to compare Image fit Contain on the same notes.

The notes under `Machine/Reference/YouTube/` are synthetic (`FAKE...` ids, `example.invalid` URLs). They include the recommended shapes (wiki-link and remote URL), an empty cover, and comparison cases (plain path, embed syntax, hex color, body-only image).

A `.obsidian/` folder may appear after you open the folder. Do not commit it; it is machine-local state.
