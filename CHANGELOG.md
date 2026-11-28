# Changelog

All notable changes to Feathershelf are documented here.
Format loosely follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [0.1.0] — 2026-11-26

Initial implementation, built in phases:

### Added
- **EPUB → Markdown** conversion: dependency-free ZIP/DEFLATE reader, OPF/NCX/nav parser, hand-written HTML→Markdown converter.
- **PDF → Markdown** conversion via `pdfjs-dist` (text + outline extraction), lazy-loaded as a separate chunk so it never adds weight to Obsidian's startup.
- Reading progress tracking: automatic resume on file open, scroll-based position saving, manual "mark position" command — stored in the note's own frontmatter.
- Per-paragraph block references (`^sN`) for fine-grained resume (not just per-page).
- "Jump to chapter" command (fuzzy search over the note's own headings).
- Per-book font zoom (increase/decrease), stored per note.
- Native `%% %%` comments: insert command + "list comments in this book" command.
- Calibre bridge: optional "Convert other format (MOBI/AZW3/FB2/DOCX) via Calibre" command, desktop-only, gracefully absent/failing when Calibre isn't installed.
- Optional illustrations → text art, via a vendored copy of the sibling plugin Brailliant's pure converter (Braille/ASCII, off by default).
- Table of contents built from unique block references (`^cN`) rather than heading text, so duplicate chapter titles never create ambiguous links.
- Settings: destination folder, illustration conversion toggle, illustration art width.
- **Paginated e-reader mode**: one page visible at a time via CSS multi-column, reachable from a command or from the file/editor context menu on any converted book; persists which file is open across Obsidian restarts.
- **Library view ("Estante de livros")**: lists every converted book with its reading progress, in a card grid or a list (your choice, remembered across sessions), sortable by recently-read / % complete / title, with a manual refresh button.
- **Reading goals**: set a target date per book (frontmatter-only, no separate state); the library computes and shows one of four statuses — ahead / on track / behind / done — by dividing the book into equal daily chunks between a start date and the target, and comparing against actual progress (with a tolerance band so small day-to-day noise doesn't flip the status).
- **Reading pace history**: a lightweight, capped, one-entry-per-day log (`feather-reading-log`) feeds a second, independent "actual pace" line in the library — how you've really been reading recently, separate from the goal's plan.

### Fixed during development (real-book testing)
- Chapters sharing one source HTML file (common in Project Gutenberg EPUBs) weren't all getting their own heading — fixed by matching the index against in-file anchors/fragments, not just whole-file hrefs.
- Chapter titles glued together without a space (e.g. "CHAPTER 1Old Man America") — fixed by joining child text nodes with spaces when extracting heading text.
- Duplicate "Copyright" heading surviving the de-duplication pass due to a stray blank line between occurrences.
- Resume landing on the start of a chapter instead of the exact paragraph — root cause was one block ref per source file (~1 per chapter); fixed with a global per-paragraph counter.
- PDF conversion of slide decks (PowerPoint-exported PDFs): paragraphs from unrelated text boxes (title + several bullets) were merging into one giant block because slide text rarely ends in sentence punctuation — fixed by also breaking paragraphs on a large vertical gap between lines, not punctuation alone.
- PDF title falling back to PowerPoint/Word's generic placeholder ("Apresentação do PowerPoint" / "PowerPoint Presentation") instead of the source file name.
- `main.js` ballooned from ~16KB to ~425KB once PDF support was added, because `pdfjs-dist` was imported at the top of the file and therefore executed on every Obsidian boot for every user — fixed by moving it to its own dynamically-imported ESM chunk (`pdf-engine.js`), restoring `main.js` to ~17-20KB.
- `child_process`/`fs`/etc. (used by the Calibre bridge) placed inside function bodies via lazy `require()`, never as a top-level `import` — a top-level import would execute on every platform including Obsidian Mobile, which has no such modules, breaking the whole plugin for users who never touch Calibre.
- Paginated mode: padding on the same element as `column-width` was being deducted from every column combined (not per-column), causing a growing visual offset after a few page turns — fixed by moving the margin to each child element instead.
- Paginated mode: an image and its zoom control (two separate DOM elements) could land on different pages when the break fell between them — fixed with `break-inside: avoid`; a portrait cover image taller than one whole page needed a further fix (`fitWideBlocksToPage()` now scales by both width and height, not just width).
- The paginated view didn't implement Obsidian's `getState()`/`setState()`, so which book was open wasn't restored after restarting the app — fixed, plus an explicit "no book loaded in this tab" empty state for leaves that predate the fix.
- A race between `processFrontMatter()` resolving and Obsidian's `metadataCache` finishing its re-index meant re-reading the cache right after a write (e.g. saving a reading goal) could observe stale data — fixed by having the library keep its own in-memory book list and mutate it directly on save, instead of re-reading the cache on the same tick.

### Pre-publish audit (full `eslint-plugin-obsidianmd` pass, same ruleset the community directory runs)
- Both custom views were injecting a `<style>` tag into `document.head` via JS — not allowed by the directory (`no-forbidden-elements`). Moved all CSS into a proper `styles.css`, which Obsidian loads automatically next to `main.js`; the dynamic injection code was removed entirely.
- `document.createElement(...)` calls on plugin-owned code (file-picker `<input>`, injected `<style>` tags) replaced with the global `createEl(...)` helper; left `document.createElement("canvas")` as-is in the vendored, deliberately Obsidian-free Brailliant converter (using the ambient `createEl` there would be a real, not just cosmetic, dependency on the Obsidian runtime).
- Direct `el.style.prop = value` assignments (progress bar width, page-turn `transform`, font-size zoom, canvas fit-to-page sizing) replaced with `el.setCssStyles({...})`.
- A raw `createEl("h2", ...)` heading in the settings tab replaced with `new Setting(...).setName(...).setHeading()`.
- `processFrontMatter`'s callback parameter is typed `any` by Obsidian's own API; annotated it explicitly as `Record<string, unknown>` at every call site to remove `no-unsafe-member-access` findings without `any` anywhere in application code.
- Typed `pdfjs-dist`'s outline-walking code for real (own `PdfOutlineNode` interface instead of `any`/`any[]`, `Parameters<...>` to recover the exact `getPageIndex` argument type) — pdfjs-dist's own generated types fall back to `any` for the outline's recursive `items` field.
- Removed two genuinely-unused `test-entry.ts` scaffolding files (dev-only standalone test harnesses, never part of the real build) and two dead unused constants, all flagged as lint noise with zero shipping value.
- Deprecated `workspace.activeLeaf` replaced with `getActiveViewOfType(BookView) === this` for the paginated view's own-tab keyboard-shortcut check.
- Two Node-builtin-import warnings in the Calibre bridge (`no-nodejs-modules`) were silenced for real, not suppressed: added an explicit `if (!Platform.isDesktopApp) return null` guard right before each lazy `require()` — the linter traces that guard and stops flagging the call, and it's also a genuine defense-in-depth improvement.
- Zero errors and one single, deliberate warning remain (the vendored Brailliant canvas creation, kept framework-agnostic on purpose) — confirmed with the same `eslint-plugin-obsidianmd` recommended config the community directory's automated review runs, via a throwaway config bypassing this project's own (narrower) local ignores.
- Also checked and confirmed clean: no hardcoded secrets/keys/tokens, no personal file paths or usernames, no `eval`, no non-localhost network calls, `manifest.json`'s `description` doesn't contain the word "Obsidian", `authorUrl` points at the author's profile (not the repo), `minAppVersion` matches the real minimum required by every Obsidian API actually used, GitHub secret-scanning reports zero alerts, and repository Issues are enabled.

### Real community-review findings (first submission to `community.obsidian.md`) — fixed beyond what the local audit above caught
The local `eslint-plugin-obsidianmd` pass above was a simulation and missed several real findings; fixed each one directly against the bot's own report instead of trusting the simulation further:
- **Release had no matching GitHub release for the manifest version** — recreating the `0.1.0` release (while re-pointing its tag at the audited commit) had desynced it from `manifest.json`; fixed by re-tagging and recreating the release so both match exactly, with no `v` prefix.
- **`minAppVersion` ("1.4.0") was lower than what the code actually needs** — `processFrontMatter` is `@since 1.4.4`; bumped `minAppVersion` and `versions.json` to `1.4.4`.
- **Settings heading repeated the plugin's own name** ("Feathershelf") — not allowed (the tab already shows the plugin name); removed the heading entirely.
- **Unsafe dynamic `import()` argument** — a non-literal import path typed as `any`; added an explicit `type PdfEngineModule = typeof import("./pdf/engine-entry")` and cast the import's result to it.
- **`calibre/bridge.ts` cascade of "unsafe" findings** from raw, untyped `require()` results — rewritten with proper interfaces for the Node built-ins it bridges to (`child_process`, `fs`, `os`, `path`, `util`), and the `Platform.isDesktopApp` guard moved to *inside* every function that calls `require()`, not just at the call site, since the linter traces the guard per-function.
- **`editor.cm` (CodeMirror 6) typed as raw `any`** in `reading.ts` — introduced a small `CmViewLike` interface covering only the handful of properties actually read, instead of `any`.
- **`AnchorMap`, declared as an `interface` with an index signature, made `Object.entries()` fall back to its untyped overload** (`[string, any][]`) in the linter's TS environment — switched to a `Record<string, number>` type alias, which infers correctly everywhere; the same union-widening issue hit `cache?.blocks ?? {}` in `BookView.ts` (fixed with an explicit `Record<string, BlockCache>` annotation).
- **Two `input.addEventListener("change", async () => {...})` handlers** returned a `Promise` where a `void`-returning listener was expected (an unhandled rejection risk) — wrapped each in a synchronous outer callback that calls an inner `async` IIFE marked with `void`.
- **`loadSettings()` spread `await this.loadData()` directly** — `loadData()` is untyped (`any`) by Obsidian's own API — fixed by casting it once to `Partial<FeathershelfSettings> | null` right after the await, before it ever touches `Object.assign`.
- **`setTimeout`/`atob`-adjacent window global calls** — two bare `setTimeout(...)` calls switched to `window.setTimeout(...)` (popout-window compatibility), and one `{ capture: true } as any` assertion removed as genuinely unnecessary.
- **Release listed `pdf-engine.js`/`pdf.worker.js` as loose assets the official Community Plugins installer never downloads** (it only fetches `manifest.json`/`main.js`/`styles.css` from a release) — this silently broke PDF conversion for anyone installing the "proper" way. Fixed architecturally, not by just deleting the files: `pdfjs-dist` and its worker are now built in-memory by `esbuild.config.mjs` and embedded as base64 text directly inside `main.js` (`src/pdf/embedded-assets.ts`, auto-generated on every build), decoded into a `Blob`/`URL.createObjectURL()` only the first time a PDF is actually converted — so the zero-boot-cost property is unchanged (it's still inert text until that moment), but the plugin is now fully self-contained for every install method. Validated end-to-end in a real browser, with the real build output, against a real Calibre-generated PDF, before shipping.
- One more artifact-attestation *recommendation* (not an error) remains open: GitHub artifact attestations for release assets, which need a signed CI-based release workflow rather than a manual `gh release create` — left for the first post-launch iteration.
