// Fase 5: modo de leitura paginado — "página" em vez de rolagem contínua,
// usando o CSS multi-column do próprio navegador pra reflow automático
// (ver pagination.ts pra mais detalhes e o resultado do spike técnico).

import { App, FuzzySuggestModal, ItemView, MarkdownRenderer, Notice, TFile, WorkspaceLeaf, type ViewStateResult } from "obsidian";
import { blockIdForPage, injectAnchors, measurePages, pageForBlockId, type AnchorMap } from "./pagination";
import { appendReadingLogEntry, computeReadingProgress, parseReadingLog, serializeReadingLog } from "../shared";

export const BOOK_VIEW_TYPE = "feathershelf-book-view";

/** Abre um livro Feathershelf no modo de leitura paginado numa aba nova.
 *  Reusada pelo comando/menu de contexto E pela estante de livros (Fase 6) —
 *  um único caminho, nenhuma lógica duplicada entre os dois pontos de entrada. */
export async function openBookView(app: App, file: TFile): Promise<void> {
  const leaf = app.workspace.getLeaf("tab");
  await leaf.setViewState({ type: BOOK_VIEW_TYPE, active: true, state: { filePath: file.path } });
}

const FONT_MIN = 0.6;
const FONT_MAX = 2.5;
const FONT_STEP = 0.1;

interface ChapterEntry {
  heading: string;
  blockId: string; // com "^" na frente
}

// Sempre SOBRESCREVE o conteúdo da tag de estilo (nunca "só injeta se não
// existir") — crítico pra funcionar depois de um reload do plugin (não um
// reload completo do Obsidian): a tag <style> antiga continua viva no DOM
// entre reloads de plugin, então uma checagem "já existe, não faço nada"
// deixaria CSS desatualizado em vigor pra sempre até reiniciar o app inteiro.
function injectStyles() {
  let style = document.getElementById("feathershelf-book-view-styles") as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = "feathershelf-book-view-styles";
    document.head.appendChild(style);
  }
  style.textContent = `
.feather-book-view { display: flex; flex-direction: column; height: 100%; }
.feather-book-pagecount { text-align: center; font-size: 0.8em; color: var(--text-muted); padding: 4px 0; flex: 0 0 auto; user-select: none; }
.feather-book-viewport { position: relative; flex: 1 1 auto; overflow: hidden; }
.feather-book-flow {
  height: 100%;
  column-gap: 0;
  column-count: 1; /* crítico: sem isso, o navegador cabe VÁRIAS colunas lado a lado numa tela larga em vez de uma por vez */
  box-sizing: border-box;
  transition: transform 0.18s ease-out;
  overflow-wrap: anywhere;
}
/* IMPORTANTE: a margem visual (respiro lateral) vai nos FILHOS, nunca como
   padding no próprio contêiner de colunas. Padding no contêiner multi-column
   reduz o espaço disponível pra TODAS as colunas somadas, não por coluna —
   isso desalinhava a largura real de cada coluna com a largura usada pelo
   JS pro translateX, causando desvio que crescia a cada página virada (o
   "sobra espaço, corta ao virar" reportado pelo usuário). */
.feather-book-flow > * { margin-left: 36px; margin-right: 36px; }
.feather-book-flow img,
.feather-book-flow canvas { max-width: calc(100% - 72px); height: auto; }
.feather-book-flow pre { overflow: hidden; } /* a largura real é ajustada via JS (fitWideBlocksToPage) */
/* O bloco de ilustração (texto-arte puro em <pre>, OU o canvas + barra de
   zoom do Brailliant quando instalado) nunca deve quebrar no meio entre
   páginas — senão a imagem fica numa página e o controle de zoom/legenda
   na seguinte, como reportado pelo usuário. */
.feather-book-flow pre,
.feather-book-flow .img2text-container { break-inside: avoid; -webkit-column-break-inside: avoid; }
.feather-book-zone { position: absolute; top: 0; bottom: 0; width: 28%; cursor: pointer; z-index: 5; }
.feather-book-zone-left { left: 0; }
.feather-book-zone-right { right: 0; }
.feather-book-zone:hover { background: var(--background-modifier-hover); opacity: 0.4; }
.feather-book-empty { text-align: center; color: var(--text-muted); margin-top: 15%; }
`;
}

export class BookView extends ItemView {
  private file: TFile | null = null;
  private flowEl!: HTMLElement;
  private viewportEl!: HTMLElement;
  private pageIndicatorEl!: HTMLElement;
  private anchorMap: AnchorMap = {};
  private totalPages = 1;
  private currentPage = 0;
  private pageWidth = 0;
  private fontScale = 1;
  private resizeObserver: ResizeObserver | null = null;
  private contentObserver: MutationObserver | null = null;
  private resizeTimer: number | null = null;
  private saveTimer: number | null = null;
  private renderedOnce = false;
  private pendingFilePath: string | null = null;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  getViewType(): string {
    return BOOK_VIEW_TYPE;
  }
  getDisplayText(): string {
    return this.file ? this.file.basename : "Feathershelf";
  }
  getIcon(): string {
    return "book-open";
  }

  // Sem isso, o Obsidian não sabe qual arquivo esta aba estava mostrando —
  // ao reabrir o app, ele recria a BookView vazia (sem nenhum livro), que é
  // exatamente o "fica com problema, não carrega" reportado pelo usuário.
  // getState()/setState() é a API do Obsidian pra persistir e restaurar o
  // estado de uma view customizada entre sessões (salvo no workspace.json).
  getState(): Record<string, unknown> {
    return { filePath: this.file?.path ?? null };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const filePath = (state as { filePath?: string } | null)?.filePath;
    if (filePath) {
      this.pendingFilePath = filePath;
      await this.maybeLoadPendingFile();
    }
    await super.setState(state, result);
  }

  // Não dá pra saber com certeza se onOpen() ou setState() roda primeiro
  // durante a restauração do workspace ao reiniciar o Obsidian — chamado
  // nos dois lugares, só carrega de fato quando o DOM (flowEl) já existe.
  private async maybeLoadPendingFile() {
    if (!this.pendingFilePath || !this.flowEl) return;
    const path = this.pendingFilePath;
    this.pendingFilePath = null;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      await this.setFile(file);
    } else {
      // o arquivo salvo no estado não existe mais (movido/renomeado/apagado)
      new Notice(`Feathershelf: não encontrei mais "${path}" no vault.`);
      this.showEmptyState();
    }
  }

  async onOpen() {
    injectStyles();
    this.contentEl.empty();
    this.contentEl.addClass("feather-book-view");

    this.addAction("list", "Ir para capítulo...", () => this.openChapterJump());
    this.addAction("minus", "Diminuir fonte", () => void this.adjustFont(-FONT_STEP));
    this.addAction("plus", "Aumentar fonte", () => void this.adjustFont(FONT_STEP));
    this.addAction("file-text", "Abrir nota normalmente", () => void this.openNormally());

    this.viewportEl = this.contentEl.createDiv({ cls: "feather-book-viewport" });
    this.flowEl = this.viewportEl.createDiv({ cls: "feather-book-flow" });
    this.pageIndicatorEl = this.contentEl.createDiv({ cls: "feather-book-pagecount" });

    const zoneLeft = this.viewportEl.createDiv({ cls: "feather-book-zone feather-book-zone-left" });
    const zoneRight = this.viewportEl.createDiv({ cls: "feather-book-zone feather-book-zone-right" });
    this.registerDomEvent(zoneLeft, "click", () => this.goToPage(this.currentPage - 1));
    this.registerDomEvent(zoneRight, "click", () => this.goToPage(this.currentPage + 1));
    this.registerDomEvent(this.flowEl, "click", (evt) => this.onContentClick(evt));

    this.registerDomEvent(window, "keydown", this.onKeydown);

    this.resizeObserver = new ResizeObserver(() => this.scheduleRepaginate());
    this.resizeObserver.observe(this.viewportEl);

    // Processadores de bloco de terceiros (ex: o Brailliant pintando um
    // canvas colorido no lugar do texto-arte) rodam DEPOIS que
    // MarkdownRenderer.render() já resolveu, de forma assíncrona (lêem a
    // imagem original do vault, decodificam, só então desenham). Sem isso,
    // a paginação calculada ficaria baseada no layout de ANTES desse
    // conteúdo aparecer — exatamente a causa da página desalinhada
    // reportada pelo usuário. Observa qualquer mudança no conteúdo
    // renderizado e recalcula, com o mesmo debounce do resize.
    this.contentObserver = new MutationObserver(() => this.scheduleRepaginate());
    this.contentObserver.observe(this.flowEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "width", "height", "src"],
    });

    await this.maybeLoadPendingFile();
    if (!this.file) this.showEmptyState();
  }

  // Acontece quando a aba é restaurada sem nenhum arquivo associado de
  // verdade (ex: estado salvo antes de getState()/setState() existirem, ou
  // o arquivo original foi movido/apagado) — tela em branco sem explicação
  // nenhuma era exatamente o "fica com problema, não carrega" reportado.
  private showEmptyState() {
    this.flowEl.empty();
    const msg = this.flowEl.createDiv({ cls: "feather-book-empty" });
    msg.createEl("p", { text: "Nenhum livro carregado nesta aba." });
    msg.createEl("p", {
      text: 'Feche esta aba e abra um livro pelo comando "Abrir em modo de leitura (paginado)" ou pelo menu de contexto da nota.',
    });
  }

  async onClose() {
    this.resizeObserver?.disconnect();
    this.contentObserver?.disconnect();
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
  }

  private onKeydown = (evt: KeyboardEvent) => {
    if (!this.file || this.leaf !== this.app.workspace.activeLeaf) return;
    if (evt.key === "ArrowRight" || evt.key === " ") {
      evt.preventDefault();
      this.goToPage(this.currentPage + 1);
    } else if (evt.key === "ArrowLeft") {
      evt.preventDefault();
      this.goToPage(this.currentPage - 1);
    }
  };

  async setFile(file: TFile) {
    this.file = file;
    this.renderedOnce = false;
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    this.fontScale = typeof fm?.["feather-font-scale"] === "number" ? fm["feather-font-scale"] : 1;
    this.flowEl.style.fontSize = `${this.fontScale}em`;

    const raw = await this.app.vault.read(file);
    const body = this.stripFrontmatter(raw);
    this.flowEl.empty();
    await MarkdownRenderer.render(this.app, injectAnchors(body), this.flowEl, file.path, this);

    await this.repaginate();
    this.renderedOnce = true;
    this.restoreSavedPosition(fm?.["feather-last-pos"]);
  }

  private stripFrontmatter(raw: string): string {
    return raw.replace(/^---\n[\s\S]*?\n---\n/, "");
  }

  // Links internos (ex: o índice do livro, [[#^c5|Título]]) apontam pra um
  // block ref do PRÓPRIO arquivo — interceptados aqui pra virar página em
  // vez de abrir uma aba de editor normal (que seria o comportamento padrão
  // do Obsidian e tiraria o usuário do modo de leitura).
  private onContentClick(evt: MouseEvent) {
    const target = evt.target as HTMLElement;
    const link = target.closest("a.internal-link") as HTMLAnchorElement | null;
    if (!link) return;
    const href = link.getAttribute("href") || link.dataset.href || "";
    const match = href.match(/\^([a-z]\d+)$/i);
    if (!match) return; // link externo ou pra outro arquivo — Obsidian trata normal
    evt.preventDefault();
    evt.stopPropagation();
    const page = pageForBlockId(this.anchorMap, `^${match[1]}`);
    if (page !== null) this.goToPage(page);
  }

  private scheduleRepaginate() {
    if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => void this.repaginate(), 150);
  }

  private async repaginate() {
    if (!this.flowEl.isConnected) return;
    const width = this.viewportEl.clientWidth;
    if (width <= 0) return;
    this.flowEl.style.columnWidth = `${width}px`;
    this.fitWideBlocksToPage(width);
    const { totalPages, anchorMap } = measurePages(this.flowEl, width);
    // Guarda a posição como FRAÇÃO da página atual antes de recalcular —
    // sobrevive ao redimensionamento sem voltar sempre pro início do livro.
    const fraction = this.renderedOnce && this.totalPages > 0 ? this.currentPage / this.totalPages : 0;
    this.pageWidth = width;
    this.totalPages = totalPages;
    this.anchorMap = anchorMap;
    const target = this.renderedOnce ? Math.round(fraction * totalPages) : this.currentPage;
    this.goToPage(target, true);
  }

  // Arte de texto (Braille/ASCII) é texto monoespaçado largo (até 220+
  // caracteres por linha) dentro de um <pre> que não encolhe sozinho —
  // sem isso, a imagem simplesmente fica cortada pelo overflow:hidden da
  // página. Encolhe o font-size do bloco até a linha mais larga caber na
  // página (nunca abaixo de 15% do tamanho original, pra não desaparecer
  // de vez).
  //
  // Quando o Brailliant está instalado, o bloco vira um <canvas> em vez de
  // texto — ele já respeita a LARGURA via CSS (max-width), mas sozinho isso
  // não basta: uma imagem alta (ex: capa em formato retrato) pode ficar bem
  // mais ALTA que uma página inteira só de ajustar a largura, empurrando o
  // controle de zoom (que é outro elemento, logo abaixo) pra página
  // seguinte — break-inside não ajuda aqui porque o bloco sozinho já não
  // cabe na altura disponível, não importa onde a quebra aconteça. Por
  // isso o canvas é redimensionado explicitamente pelas DUAS dimensões
  // (largura E altura), nunca maior que o espaço real da página.
  private fitWideBlocksToPage(pageWidth: number) {
    const available = pageWidth - 72; // desconta a margem lateral de 36px de cada lado
    if (available <= 0) return;

    this.flowEl.querySelectorAll("pre").forEach((pre) => {
      const el = pre as HTMLElement;
      el.style.fontSize = ""; // reseta antes de medir — senão o encolhimento acumula a cada repaginate()
      if (el.scrollWidth > available) {
        const scale = Math.max(0.15, available / el.scrollWidth);
        el.style.fontSize = `${scale}em`;
      }
    });

    const availableHeight = Math.max(0, this.viewportEl.clientHeight - 40); // folga pra barra de zoom/legenda abaixo
    this.flowEl.querySelectorAll("canvas").forEach((c) => {
      const canvas = c as HTMLCanvasElement;
      const naturalW = canvas.width; // tamanho real do buffer de desenho, não o CSS
      const naturalH = canvas.height;
      if (!naturalW || !naturalH) return;
      const scale = Math.min(1, available / naturalW, availableHeight > 0 ? availableHeight / naturalH : 1);
      canvas.style.width = `${Math.round(naturalW * scale)}px`;
      canvas.style.height = `${Math.round(naturalH * scale)}px`;
    });
  }

  private goToPage(page: number, skipSave = false) {
    const clamped = Math.max(0, Math.min(this.totalPages - 1, page));
    this.currentPage = clamped;
    this.flowEl.style.transform = `translateX(${-clamped * this.pageWidth}px)`;
    this.pageIndicatorEl.setText(`${clamped + 1} / ${this.totalPages}`);
    if (!skipSave) this.scheduleSavePosition();
  }

  private scheduleSavePosition() {
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.savePosition(), 600);
  }

  private async savePosition() {
    if (!this.file) return;
    const blockId = blockIdForPage(this.anchorMap, this.currentPage);
    if (!blockId) return;
    await this.app.fileManager.processFrontMatter(this.file, (fm) => {
      fm["feather-last-pos"] = blockId;
      fm["feather-last-read"] = new Date().toISOString();
      const blocks = this.app.metadataCache.getFileCache(this.file!)?.blocks;
      const progress = computeReadingProgress(blocks, blockId);
      if (progress) {
        const log = parseReadingLog(fm["feather-reading-log"]);
        fm["feather-reading-log"] = serializeReadingLog(
          appendReadingLogEntry(log, new Date().toISOString().slice(0, 10), progress.index)
        );
      }
    });
  }

  private restoreSavedPosition(pos: unknown) {
    if (typeof pos !== "string") return;
    const page = pageForBlockId(this.anchorMap, pos);
    if (page !== null) this.goToPage(page, true);
  }

  private openChapterJump() {
    if (!this.file) return;
    const cache = this.app.metadataCache.getFileCache(this.file);
    const headings = (cache?.headings ?? []).filter((h) => h.level === 2);
    const blocks = cache?.blocks ?? {};
    const entries: ChapterEntry[] = [];
    for (const h of headings) {
      const match = Object.entries(blocks).find(
        ([id, b]) => /^c\d+$/.test(id) && b.position.start.line === h.position.start.line
      );
      if (match) entries.push({ heading: h.heading, blockId: `^${match[0]}` });
    }
    if (!entries.length) {
      new Notice("Este livro não tem capítulos marcados (## ) no índice.");
      return;
    }
    new ChapterPickerModal(this.app, entries, (e) => {
      const page = pageForBlockId(this.anchorMap, e.blockId);
      if (page !== null) this.goToPage(page);
    }).open();
  }

  private async adjustFont(delta: number) {
    if (!this.file) return;
    this.fontScale = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round((this.fontScale + delta) * 100) / 100));
    this.flowEl.style.fontSize = `${this.fontScale}em`;
    await this.app.fileManager.processFrontMatter(this.file, (fm) => {
      fm["feather-font-scale"] = this.fontScale;
    });
    new Notice(`Fonte deste livro: ${Math.round(this.fontScale * 100)}%`);
    await this.repaginate();
  }

  private async openNormally() {
    if (!this.file) return;
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(this.file);
  }
}

class ChapterPickerModal extends FuzzySuggestModal<ChapterEntry> {
  constructor(app: App, private chapters: ChapterEntry[], private onPick: (c: ChapterEntry) => void) {
    super(app);
    this.setPlaceholder("Ir para qual capítulo?");
  }
  getItems(): ChapterEntry[] {
    return this.chapters;
  }
  getItemText(item: ChapterEntry): string {
    return item.heading;
  }
  onChooseItem(item: ChapterEntry): void {
    this.onPick(item);
  }
}
