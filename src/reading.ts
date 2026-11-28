// Fase 2: leitura acompanhada — resume automático, índice rápido, zoom de
// fonte por livro e inserção de comentário. Tudo construído em cima de
// recursos nativos do Obsidian (frontmatter, block references ^id,
// comentários %% %%) — nenhuma UI nova além do essencial.

import { App, BlockCache, Editor, FuzzySuggestModal, MarkdownView, Notice, Plugin, TFile } from "obsidian";
import {
  RESUME_BLOCK_RE,
  appendReadingLogEntry,
  computeReadingProgress,
  parseReadingLog,
  readFrontmatterBoolean,
  readFrontmatterNumber,
  readFrontmatterString,
  serializeReadingLog,
} from "./shared";

export function isFeatherBook(app: App, file: TFile | null): boolean {
  if (!file) return false;
  const fm = app.metadataCache.getFileCache(file)?.frontmatter;
  return readFrontmatterBoolean(fm, "feather-book");
}

const FONT_MIN = 0.6;
const FONT_MAX = 2.5;
const FONT_STEP = 0.1;

interface ChapterHeading {
  heading: string;
  line: number;
}

function getChapterHeadings(app: App, file: TFile): ChapterHeading[] {
  const cache = app.metadataCache.getFileCache(file);
  return (cache?.headings ?? [])
    .filter((h) => h.level === 2)
    .map((h) => ({ heading: h.heading, line: h.position.start.line }));
}

class ChapterJumpModal extends FuzzySuggestModal<ChapterHeading> {
  constructor(app: App, private chapters: ChapterHeading[], private onPick: (c: ChapterHeading) => void) {
    super(app);
    this.setPlaceholder("Ir para qual capítulo?");
  }
  getItems(): ChapterHeading[] {
    return this.chapters;
  }
  getItemText(item: ChapterHeading): string {
    return item.heading;
  }
  onChooseItem(item: ChapterHeading): void {
    this.onPick(item);
  }
}

interface CommentEntry {
  text: string;
  line: number;
  chapter: string | null;
}

// Comentários são o `%% %%` nativo do Obsidian (ver insertComment) — não
// precisamos de armazenamento próprio, só escanear o texto já aberto no
// editor e lembrar em qual capítulo cada um caiu, pra dar contexto na lista.
function getComments(chapters: ChapterHeading[], content: string): CommentEntry[] {
  const lines = content.split("\n");
  const entries: CommentEntry[] = [];
  const re = /%%(.+?)%%/g;
  lines.forEach((lineText, i) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(lineText))) {
      const text = m[1].trim();
      if (!text) continue; // comentário vazio (placeholder recém-inserido) não entra na lista
      let chapter: string | null = null;
      for (const c of chapters) {
        if (c.line <= i) chapter = c.heading;
        else break;
      }
      entries.push({ text, line: i, chapter });
    }
  });
  return entries;
}

class CommentJumpModal extends FuzzySuggestModal<CommentEntry> {
  constructor(app: App, private comments: CommentEntry[], private onPick: (c: CommentEntry) => void) {
    super(app);
    this.setPlaceholder("Ir para qual comentário?");
  }
  getItems(): CommentEntry[] {
    return this.comments;
  }
  getItemText(item: CommentEntry): string {
    return item.chapter ? `[${item.chapter}] ${item.text}` : item.text;
  }
  onChooseItem(item: CommentEntry): void {
    this.onPick(item);
  }
}

/** Acessa a EditorView do CodeMirror 6 por baixo do wrapper do Obsidian.
 *  API não documentada (editor.cm) — formato próprio (não `any`) com só os
 *  campos que a gente realmente usa; qualquer formato inesperado cai no
 *  catch e a feature correspondente simplesmente não faz nada, sem quebrar
 *  o resto do plugin. */
interface CmViewLike {
  scrollDOM: { scrollTop: number };
  state: { doc: { lineAt(pos: number): { number: number } } };
  lineBlockAtHeight(height: number): { from: number };
}

function getCmView(editor: Editor): CmViewLike | null {
  try {
    const cm = (editor as unknown as { cm?: unknown }).cm;
    return (cm as CmViewLike | undefined) ?? null;
  } catch {
    return null;
  }
}

function lineAtScrollTop(editor: Editor): number | null {
  const cm = getCmView(editor);
  if (!cm || !cm.scrollDOM || !cm.state) return null;
  try {
    const block = cm.lineBlockAtHeight(cm.scrollDOM.scrollTop);
    return cm.state.doc.lineAt(block.from).number - 1; // CM6 é 1-indexed; Editor do Obsidian é 0-indexed
  } catch {
    return null;
  }
}

function nearestResumeBlock(app: App, file: TFile, line: number): { id: string; line: number } | null {
  const blocks: Record<string, BlockCache> | undefined = app.metadataCache.getFileCache(file)?.blocks;
  if (!blocks) return null;
  let best: { id: string; line: number } | null = null;
  // `Object.keys()` + indexação explícita em vez de `Object.entries()` +
  // desestruturação — alguns ambientes de lint/TS não resolvem a sobrecarga
  // genérica de `Object.entries()` (caem no overload `[string, any][]`),
  // disparando uma cascata de "unsafe" mesmo com `blocks` bem tipado.
  for (const id of Object.keys(blocks)) {
    if (!RESUME_BLOCK_RE.test(id)) continue;
    const block: BlockCache = blocks[id];
    const blockLine = block.position.start.line;
    if (blockLine <= line && (!best || blockLine > best.line)) {
      best = { id, line: blockLine };
    }
  }
  return best;
}

export class ReadingTracker {
  private scrollTimer: number | null = null;

  constructor(private plugin: Plugin) {}

  register() {
    const app = this.plugin.app;

    // Restaura a posição de leitura (e a fonte) ao abrir um livro. O editor
    // ainda não está montado no instante exato do evento "file-open", por
    // isso o pequeno delay — hack conhecido, documentado, best-effort.
    this.plugin.registerEvent(
      app.workspace.on("file-open", (file) => {
        if (!file || !isFeatherBook(app, file)) return;
        window.setTimeout(() => this.restorePosition(file), 120);
        window.setTimeout(() => this.applyFontScale(file), 120);
      })
    );

    // Detecta rolagem parada (~800ms) e salva qual "página" ficou visível.
    // Usa capture:true no document pra pegar o evento de scroll do editor
    // (que não faz bubble) sem precisar re-registrar o listener a cada
    // troca de aba/arquivo.
    this.plugin.registerDomEvent(
      document,
      "scroll",
      () => {
        if (this.scrollTimer) window.clearTimeout(this.scrollTimer);
        this.scrollTimer = window.setTimeout(() => this.saveCurrentPosition(), 800);
      },
      { capture: true }
    );

    this.plugin.addCommand({
      id: "feather-jump-to-chapter",
      name: "Ir para capítulo...",
      checkCallback: (checking) => {
        const file = app.workspace.getActiveFile();
        if (!file || !isFeatherBook(app, file)) return false;
        if (checking) return true;
        const chapters = getChapterHeadings(app, file);
        if (!chapters.length) {
          new Notice("Este livro não tem capítulos marcados (## ) no índice.");
          return true;
        }
        new ChapterJumpModal(app, chapters, (c) => this.jumpToLine(c.line)).open();
        return true;
      },
    });

    this.plugin.addCommand({
      id: "feather-mark-position",
      name: "Marcar página atual como meu marcador",
      checkCallback: (checking) => {
        const file = app.workspace.getActiveFile();
        if (!file || !isFeatherBook(app, file)) return false;
        if (checking) return true;
        void this.saveCurrentPosition(true);
        return true;
      },
    });

    this.plugin.addCommand({
      id: "feather-font-increase",
      name: "Aumentar fonte do livro",
      checkCallback: (checking) => this.adjustFont(checking, FONT_STEP),
    });
    this.plugin.addCommand({
      id: "feather-font-decrease",
      name: "Diminuir fonte do livro",
      checkCallback: (checking) => this.adjustFont(checking, -FONT_STEP),
    });

    this.plugin.addCommand({
      id: "feather-insert-comment",
      name: "Inserir comentário aqui",
      editorCheckCallback: (checking: boolean, editor: Editor) => {
        const file = app.workspace.getActiveFile();
        if (!file || !isFeatherBook(app, file)) return false;
        if (checking) return true;
        this.insertComment(editor);
        return true;
      },
    });

    this.plugin.addCommand({
      id: "feather-list-comments",
      name: "Listar comentários deste livro",
      editorCheckCallback: (checking: boolean, editor: Editor) => {
        const file = app.workspace.getActiveFile();
        if (!file || !isFeatherBook(app, file)) return false;
        if (checking) return true;
        const chapters = getChapterHeadings(app, file);
        const comments = getComments(chapters, editor.getValue());
        if (!comments.length) {
          new Notice("Nenhum comentário encontrado neste livro ainda (use \"Inserir comentário aqui\" pra criar um).");
          return true;
        }
        new CommentJumpModal(app, comments, (c) => this.jumpToLine(c.line)).open();
        return true;
      },
    });
  }

  private jumpToLine(line: number) {
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) return;
    const editor = view.editor;
    editor.setCursor({ line, ch: 0 });
    editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch: 0 } }, true);
  }

  private restorePosition(file: TFile) {
    const app = this.plugin.app;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    const pos = readFrontmatterString(fm, "feather-last-pos");
    if (!pos) return;
    const id = pos.replace(/^\^/, "");
    const block = app.metadataCache.getFileCache(file)?.blocks?.[id];
    if (!block) return;
    const view = app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || view.file?.path !== file.path) return;
    const editor = view.editor;
    const line = block.position.start.line;
    editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch: 0 } }, true);
  }

  private async saveCurrentPosition(manual = false) {
    const app = this.plugin.app;
    const view = app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file || !isFeatherBook(app, view.file)) return;
    const editor = view.editor;
    const line = manual ? editor.getCursor().line : lineAtScrollTop(editor);
    if (line === null) return;
    const block = nearestResumeBlock(app, view.file, line);
    if (!block) return;
    const newPos = `^${block.id}`;
    const currentFm = app.metadataCache.getFileCache(view.file)?.frontmatter;
    const current = readFrontmatterString(currentFm, "feather-last-pos");
    if (current === newPos) return;
    await app.fileManager.processFrontMatter(view.file, (fm: Record<string, unknown>) => {
      fm["feather-last-pos"] = newPos;
      fm["feather-last-read"] = new Date().toISOString();
      // histórico de ritmo real (v2 do planejamento) — reusa o mesmo índice
      // que a estante já calcula pra % de progresso, não precisa de estado novo
      const blocks = app.metadataCache.getFileCache(view.file!)?.blocks;
      const progress = computeReadingProgress(blocks, newPos);
      if (progress) {
        const log = parseReadingLog(fm["feather-reading-log"]);
        fm["feather-reading-log"] = serializeReadingLog(
          appendReadingLogEntry(log, new Date().toISOString().slice(0, 10), progress.index)
        );
      }
    });
    if (manual) new Notice(`Marcador salvo em "${block.id}".`);
  }

  private adjustFont(checking: boolean, delta: number): boolean {
    const app = this.plugin.app;
    const file = app.workspace.getActiveFile();
    if (!file || !isFeatherBook(app, file)) return false;
    if (checking) return true;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    const current = readFrontmatterNumber(fm, "feather-font-scale", 1.0);
    const next = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round((current + delta) * 100) / 100));
    void app.fileManager
      .processFrontMatter(file, (fm2: Record<string, unknown>) => {
        fm2["feather-font-scale"] = next;
      })
      .then(() => {
        this.applyFontScale(file);
        new Notice(`Fonte deste livro: ${Math.round(next * 100)}%`);
      });
    return true;
  }

  private applyFontScale(file: TFile) {
    const app = this.plugin.app;
    const view = app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || view.file?.path !== file.path) return;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    const scale = readFrontmatterNumber(fm, "feather-font-scale", 1.0);
    view.contentEl.setCssStyles({ fontSize: `${scale}em` });
  }

  private insertComment(editor: Editor) {
    const sel = editor.getSelection();
    if (sel) {
      editor.replaceSelection(`%%${sel}%%`);
      return;
    }
    const cursor = editor.getCursor();
    editor.replaceRange("%%  %%", cursor);
    editor.setCursor({ line: cursor.line, ch: cursor.ch + 3 });
  }
}
