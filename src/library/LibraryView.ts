// Fase 6: estante de livros — uma aba só que lista todo livro convertido
// no vault com o progresso de leitura de cada um, pra servir de
// acompanhamento do hábito de leitura, não só de cada livro isolado.
//
// Nenhum estado novo: tudo já existe no frontmatter (title/author,
// feather-last-pos, feather-last-read, feather-converted) e nos block refs
// resumíveis (^pN/^sN) que as Fases 2 e 5 já gravam — só lê e organiza.

import { ItemView, Modal, Notice, TFile, WorkspaceLeaf } from "obsidian";
import { computeGoalProgress, computeReadingProgress, computeRecentPace, parseReadingLog, type GoalStatus } from "../shared";
import { openBookView } from "../reader/BookView";

export const LIBRARY_VIEW_TYPE = "feathershelf-library-view";

type SortMode = "recent" | "progress" | "title";
export type LayoutMode = "grid" | "list";

/** Interface mínima pra não criar import circular com main.ts (que importa
 *  esta view) — qualquer objeto com essa forma serve, o plugin inteiro
 *  satisfaz naturalmente por tipagem estrutural. */
export interface LibrarySettingsHost {
  settings: { libraryLayoutMode: LayoutMode };
  saveSettings(): Promise<void>;
}

interface BookRow {
  file: TFile;
  title: string;
  author: string;
  percent: number;
  index: number;
  total: number; // total de blocos resumíveis — 0 = livro sem marcação de progresso (formato antigo ou nunca aberto)
  lastRead: string | null; // ISO
  converted: string | null; // YYYY-MM-DD
  targetDate: string | null; // YYYY-MM-DD — meta de leitura, opcional
  planStart: string | null; // YYYY-MM-DD — gravado sozinho quando a meta é definida pela 1a vez
  recentPace: number | null; // trechos/dia medidos de verdade no histórico — null se não há histórico suficiente
}

// CSS agora vem de styles.css (carregado automaticamente pelo Obsidian ao
// lado do manifest.json/main.js) — nunca mais injetado via JS, que a
// diretoria do Obsidian proíbe (regra obsidianmd/no-forbidden-elements).

class TargetDateModal extends Modal {
  constructor(
    app: import("obsidian").App,
    private book: BookRow,
    private onSave: (date: string | null) => void
  ) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: `Meta de leitura — ${this.book.title}` });

    const input = contentEl.createEl("input", { type: "date" });
    if (this.book.targetDate) input.value = this.book.targetDate;

    const buttons = contentEl.createDiv({ attr: { style: "display:flex; gap:8px; margin-top:12px;" } });
    const saveBtn = buttons.createEl("button", { text: "Salvar", cls: "mod-cta" });
    saveBtn.onclick = () => {
      if (!input.value) {
        new Notice("Escolha uma data.");
        return;
      }
      this.onSave(input.value);
      this.close();
    };
    if (this.book.targetDate) {
      const removeBtn = buttons.createEl("button", { text: "Remover meta" });
      removeBtn.onclick = () => {
        this.onSave(null);
        this.close();
      };
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

export class LibraryView extends ItemView {
  private sortMode: SortMode = "recent";
  private books: BookRow[] = [];

  constructor(leaf: WorkspaceLeaf, private host: LibrarySettingsHost) {
    super(leaf);
  }

  private get layoutMode(): LayoutMode {
    return this.host.settings.libraryLayoutMode;
  }
  private async setLayoutMode(mode: LayoutMode) {
    this.host.settings.libraryLayoutMode = mode;
    await this.host.saveSettings();
    this.render();
  }

  getViewType(): string {
    return LIBRARY_VIEW_TYPE;
  }
  getDisplayText(): string {
    return "Estante de livros";
  }
  getIcon(): string {
    return "library";
  }

  async onOpen() {
    this.refresh();
  }
  async onClose() {}

  /** Varre o vault de novo (pega livros novos/removidos) e renderiza. Chamado
   *  ao abrir a view e pelo botão de atualizar manual — não a cada interação
   *  pequena (como definir uma meta), que atualiza só o item em memória. */
  private refresh() {
    this.books = this.collectBooks();
    this.render();
  }

  private collectBooks(): BookRow[] {
    const rows: BookRow[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter;
      if (fm?.["feather-book"] !== true) continue;
      const progress = computeReadingProgress(cache?.blocks, fm["feather-last-pos"]);
      const pace = computeRecentPace(parseReadingLog(fm["feather-reading-log"]));
      rows.push({
        file,
        title: typeof fm.title === "string" ? fm.title : file.basename,
        author: typeof fm.author === "string" ? fm.author : "",
        percent: progress?.percent ?? 0,
        index: progress?.index ?? 0,
        total: progress?.total ?? 0,
        lastRead: typeof fm["feather-last-read"] === "string" ? fm["feather-last-read"] : null,
        converted: typeof fm["feather-converted"] === "string" ? fm["feather-converted"] : null,
        targetDate: typeof fm["feather-target-date"] === "string" ? fm["feather-target-date"] : null,
        planStart: typeof fm["feather-plan-start"] === "string" ? fm["feather-plan-start"] : null,
        recentPace: pace?.blocksPerDay ?? null,
      });
    }
    return rows;
  }

  private sortBooks(rows: BookRow[]): BookRow[] {
    const sorted = [...rows];
    switch (this.sortMode) {
      case "title":
        sorted.sort((a, b) => a.title.localeCompare(b.title, "pt-BR"));
        break;
      case "progress":
        sorted.sort((a, b) => b.percent - a.percent);
        break;
      case "recent":
      default:
        // lido recentemente primeiro; livros nunca abertos (sem feather-last-read)
        // caem pro fim, ordenados por data de conversão
        sorted.sort((a, b) => {
          const aKey = a.lastRead ?? `0000-${a.converted ?? ""}`;
          const bKey = b.lastRead ?? `0000-${b.converted ?? ""}`;
          return bKey.localeCompare(aKey);
        });
        break;
    }
    return sorted;
  }

  private render() {
    const root = this.contentEl;
    root.empty();
    root.addClass("feather-library-view");

    const header = root.createDiv({ cls: "feather-library-header" });
    header.createEl("h2", { text: "Estante de livros" });

    const controls = header.createDiv({ cls: "feather-library-controls" });

    const refreshBtn = controls.createEl("button", { text: "⟳", attr: { title: "Atualizar lista" } });
    refreshBtn.onclick = () => this.refresh();

    const layoutSelect = controls.createEl("select");
    const layoutOptions: [LayoutMode, string][] = [
      ["grid", "Cards"],
      ["list", "Lista"],
    ];
    for (const [value, label] of layoutOptions) {
      const opt = layoutSelect.createEl("option", { text: label, value });
      if (value === this.layoutMode) opt.selected = true;
    }
    layoutSelect.onchange = () => void this.setLayoutMode(layoutSelect.value as LayoutMode);

    const select = controls.createEl("select");
    const options: [SortMode, string][] = [
      ["recent", "Lido recentemente"],
      ["progress", "% concluído"],
      ["title", "Título (A-Z)"],
    ];
    for (const [value, label] of options) {
      const opt = select.createEl("option", { text: label, value });
      if (value === this.sortMode) opt.selected = true;
    }
    select.onchange = () => {
      this.sortMode = select.value as SortMode;
      this.render();
    };

    const books = this.sortBooks(this.books);
    if (!books.length) {
      root.createDiv({
        cls: "feather-library-empty",
        text: 'Nenhum livro convertido ainda. Use "Converter EPUB/PDF em livro leve" pra começar.',
      });
      return;
    }

    const isList = this.layoutMode === "list";
    const grid = root.createDiv({ cls: isList ? "feather-library-list" : "feather-library-grid" });
    for (const book of books) {
      const card = grid.createDiv({ cls: isList ? "feather-library-card feather-library-card-list" : "feather-library-card" });
      card.onclick = () => void openBookView(this.app, book.file);

      card.createDiv({ cls: "feather-library-card-title", text: book.title });
      if (book.author) card.createDiv({ cls: "feather-library-card-author", text: book.author });

      // barra+percentual+status ficam sempre agrupados num bloco só, grudado
      // no fim do card (CSS: margin-top:auto nesse bloco) — logo acima do botão.
      const progressHost = card.createDiv({ cls: "feather-library-progress-col" });

      if (book.targetDate && book.planStart && book.total) {
        const goal = computeGoalProgress(book.total, book.index, book.planStart, book.targetDate);
        const badge = progressHost.createDiv({
          cls: `feather-library-status feather-status-${this.statusClass(goal.status)}`,
          text: this.statusLabel(goal.status),
        });
        badge.setAttr(
          "title",
          `Esperado até hoje: ${goal.expectedIndex}/${goal.total} — real: ${goal.actualIndex}/${goal.total} (ritmo do plano: ${goal.blocksPerDay}/dia)`
        );
      }

      const bar = progressHost.createDiv({ cls: "feather-library-bar" });
      bar.createDiv({ cls: "feather-library-bar-fill" }).setCssStyles({ width: `${book.percent}%` });
      progressHost.createDiv({ cls: "feather-library-percent", text: book.total ? `${book.percent}%` : "não iniciado" });

      if (book.targetDate && book.total) {
        const [y, m, d] = book.targetDate.split("-");
        progressHost.createDiv({ cls: "feather-library-plan", text: `Meta: ${d}/${m}/${y}` });
      }
      if (book.recentPace !== null) {
        progressHost.createDiv({ cls: "feather-library-plan", text: `Ritmo real: ${book.recentPace}/dia` });
      }

      const goalBtn = card.createEl("button", {
        cls: "feather-library-goal-btn",
        text: book.targetDate ? "Editar meta" : "Definir meta",
      });
      goalBtn.onclick = (evt) => {
        evt.stopPropagation(); // não abre o livro ao clicar no botão
        new TargetDateModal(this.app, book, (date) => void this.saveTargetDate(book, date)).open();
      };
    }
  }

  private statusLabel(status: GoalStatus): string {
    switch (status) {
      case "ahead":
        return "Adiantado";
      case "behind":
        return "Atrasado";
      case "done":
        return "Concluído 🎉";
      case "onTrack":
      default:
        return "Em dia";
    }
  }

  private statusClass(status: GoalStatus): string {
    switch (status) {
      case "ahead":
        return "ahead";
      case "behind":
        return "behind";
      case "done":
        return "done";
      case "onTrack":
      default:
        return "ontrack";
    }
  }

  private async saveTargetDate(book: BookRow, date: string | null) {
    // Define feather-plan-start só na 1a vez que a meta é definida (fica igual
    // até o usuário remover a meta) — é o que divide "total do livro" por
    // "dias do plano inteiro" em partes iguais pro cálculo de status.
    const planStart = date ? book.planStart ?? new Date().toISOString().slice(0, 10) : null;
    await this.app.fileManager.processFrontMatter(book.file, (fm: Record<string, unknown>) => {
      if (date) {
        fm["feather-target-date"] = date;
        fm["feather-plan-start"] = planStart;
      } else {
        delete fm["feather-target-date"];
        delete fm["feather-plan-start"];
      }
    });
    // Atualiza o item em memória direto, sem esperar o metadataCache recarregar
    // (ele é assíncrono — reler na hora podia pegar o frontmatter antigo e
    // parecer que "não fez nada", que foi exatamente o bug relatado).
    book.targetDate = date;
    book.planStart = planStart;
    this.render();
  }
}
