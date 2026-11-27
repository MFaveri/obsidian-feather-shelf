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
