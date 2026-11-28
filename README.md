# Feathershelf

**Turn heavy EPUB/PDF books into a single, light, plain-text Markdown note — with reading progress, a jumpable table of contents, font zoom and inline comments, all using Obsidian's own native features.**

Feathershelf converts a book into one `.md` file: pure text, greppable, diffable in git, syncs anywhere, opens in literally any text editor. No attachments folder, no binary blobs, no second vault for "media". If the sibling plugin [Brailliant](https://github.com/MFaveri/obsidian-brailliant) is conceptually its cousin (images → text), Feathershelf is the same idea applied to whole books.

> **⚠️ Early release, actively being tested.** This is a first public release — the core conversion/reading/library features work and have been tested on real books, but coverage is still limited (a handful of EPUBs/PDFs, one synthetic Calibre test file so far). Expect occasional rough edges, especially on unusual EPUB/PDF structures or exotic Calibre-only formats (MOBI/AZW3/FB2). Bug reports and odd-book repro cases are genuinely welcome — please [open an issue](https://github.com/MFaveri/obsidian-feather-shelf/issues) with what broke and, if you can, the file that triggered it. Back up anything important before converting, as with any early-stage plugin.

## Why

A 400-page EPUB is a ZIP full of HTML, CSS, fonts and images. A scanned-looking PDF is often 50MB+. Neither greps, diffs cleanly, or opens in Notepad. Feathershelf throws away everything that isn't the actual words — chapters, paragraphs, the table of contents — and keeps the result readable, searchable and genuinely light.

## Features

- **EPUB → Markdown**, no external dependencies: ships its own minimal ZIP/DEFLATE reader (`DecompressionStream`), OPF/NCX/nav parser and HTML→Markdown converter.
- **PDF → Markdown**, via the only external library in the whole project (`pdfjs-dist`, used strictly for text/outline extraction) — lazy-loaded as its own chunk so it never slows down Obsidian's startup for users who only convert EPUBs.
- **Reading progress that actually resumes**, down to the paragraph, not just the chapter — stored in the note's own frontmatter (portable across devices, survives copying the file anywhere).
- **Paginated e-reader mode** — one page visible at a time (CSS multi-column under the hood), with page-turn navigation, available from a command or right from the file/editor context menu on any converted book.
- **A library view** ("Estante de livros") listing every converted book with its reading progress — cards or list layout (your choice, remembered across sessions), sortable by recently-read / % complete / title.
- **Reading goals, with real status tracking** — set a target date per book (stored in frontmatter, no separate database); the library shows whether you're ahead, on track, behind or done, by dividing the book into equal daily chunks and comparing against what you've actually read. A second, independent line shows your *actual* recent pace (blocks/day measured from a lightweight read-position history), separate from the plan.
- **Jump to chapter** via a fuzzy-searchable command, using Obsidian's own heading index.
- **Font zoom per book**, stored per note, not global.
- **Comments** are just Obsidian's native `%% %%` syntax — "List comments in this book" scans and jumps to them; nothing proprietary, nothing that breaks if you open the note somewhere else.
- **Optional MOBI/AZW3/FB2/DOCX support** via your own local [Calibre](https://calibre-ebook.com/) install (`ebook-convert`) — desktop only, fully optional, the command doesn't even appear if Calibre isn't found.
- **Optional illustrations as text art**, via a vendored copy of Brailliant's pure converter — off by default (keeps notes light), one toggle away; when on, converts every illustration unless you set an explicit per-book cap.
- **Duplicate chapter titles never break navigation** — the table of contents links to unique block references, not to title text, so two chapters named "Epilogue" never collide.

## Installation

**Manual install (works today):**
1. Download `manifest.json`, `main.js` and `styles.css` from the latest release.
2. Copy all three into `<your vault>/.obsidian/plugins/feathershelf/`.
3. Reload Obsidian and enable **Feathershelf** in Settings → Community plugins.

**Via [BRAT](https://github.com/TfTHacker/obsidian42-brat):** add the repo as a beta plugin.

## Usage

- **Convert EPUB in livro leve** — pick an `.epub` file, get a single Markdown note back.
- **Converter PDF em livro leve** — same, for `.pdf` (text-based PDFs only; scanned/image-only PDFs are detected and rejected with a clear message — OCR is out of scope).
- **Converter outro formato (MOBI/AZW3/FB2/DOCX) via Calibre** — desktop only, requires Calibre installed; converts through EPUB under the hood, reusing the exact same pipeline.
- **Abrir em modo de leitura (paginado)** — switches a converted book into the e-reader-style paginated view; also available by right-clicking the file or from the editor's context menu.
- **Abrir estante de livros** — opens the library view (also available from the ribbon icon).
- **Ir para capítulo...** — jump to any chapter via fuzzy search.
- **Aumentar/Diminuir fonte do livro** — per-book zoom, saved in frontmatter.
- **Inserir comentário aqui** / **Listar comentários deste livro** — native `%% %%` comments, with a quick way to browse them all.
- **Marcar página atual como meu marcador** — manually pin your resume position (automatic resume also runs on scroll).

## How a book is structured

Every converted book is one file:

```
---
feather-book: true
feather-source: "original-file-name.epub"
feather-format: epub
feather-id: "a1b2c3d4e5f6a7b8"
title: "..."
author: "..."
feather-converted: 2026-11-26
feather-font-scale: 1.0
feather-last-pos: "^s142"
---

# Title

## Índice
- [[#^c1|Chapter 1]]
- [[#^c2|Chapter 2]]
...

###### p. 1
^p1

Paragraph text here. ^s1

Next paragraph. ^s2

## Chapter 1 ^c1
...
```

- `^pN` block refs mark original page/file boundaries (EPUB spine item, or real PDF page).
- `^sN` block refs mark every single paragraph — this is what lets "resume reading" land on the exact paragraph, not just the start of a page.
- `^cN` block refs mark chapter headings — the index always links to these, never to the heading's own text, so duplicate chapter titles never create an ambiguous link.

Three more frontmatter fields appear only if you use the matching feature, all still plain text: `feather-target-date` + `feather-plan-start` (reading goal, set from the library view), and `feather-reading-log` (a capped list of `"YYYY-MM-DD:index"` entries, at most one per day, used to compute your actual recent reading pace).

## Design principles

1. **Everything becomes text.** The final file is a plain `.md`, opens anywhere, greps, diffs, syncs.
2. **Zero embedded binaries.** No loose images, fonts or blobs. Illustrations either become text art (opt-in) or are dropped.
3. **Minimize runtime dependencies.** Prefer native browser/Electron features over npm libraries. `pdfjs-dist` is the sole exception — extracting PDF text reliably is not worth reimplementing.
4. **Minimize installed plugins.** Reading features (TOC, comments, resume) lean on native Obsidian capabilities (`%% %%` comments, block refs, the built-in Outline pane) instead of custom UI wherever the native feature already works.
5. **One file per book.** Not a folder with one file per chapter — that's what makes the result genuinely light and portable.
6. **A heavy dependency you accept ≠ a heavy dependency at boot.** `pdfjs-dist` never loads until the PDF command actually runs: it (and its worker) travel as inert base64 text embedded in `main.js` — this is also why the plugin only ships 3 files, since the official Community Plugins installer only fetches `manifest.json`/`main.js`/`styles.css` from a release — and only turn into real code via a `Blob`/dynamic `import()` the first time a PDF is converted. The same applies to the Calibre bridge's Node built-ins, kept inside lazy `require()` calls so the plugin never breaks on mobile just by existing.

## Contributing

Plain TypeScript + esbuild, no framework:

```bash
npm install
npm run typecheck
npm run build
```

## License

[MIT](./LICENSE)
