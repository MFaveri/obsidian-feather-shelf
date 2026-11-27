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

function injectLibraryStyles() {
  const ID = "feathershelf-library-styles";
  let style = document.getElementById(ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = ID;
    document.head.appendChild(style);
  }
  style.textContent = `
.feather-library-view { padding: 12px 16px; overflow-y: auto; height: 100%; }
.feather-library-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.feather-library-header h2 { margin: 0; }
.feather-library-empty { color: var(--text-muted); margin-top: 10%; text-align: center; }
.feather-library-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 14px;
  margin-top: 8px;
}
.feather-library-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.feather-library-card {
  border: 1px solid var(--background-modifier-border);
  border-radius: 8px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--background-secondary);
  cursor: pointer;
}
.feather-library-card:hover { background: var(--background-modifier-hover); }
/* Visão em lista: tudo numa linha só, em vez de empilhado num card quadrado. */
.feather-library-card-list { flex-direction: row; align-items: center; gap: 16px; }
.feather-library-card-list .feather-library-card-title { flex: 1 1 auto; -webkit-line-clamp: 1; }
.feather-library-card-list .feather-library-card-author { flex: 0 0 160px; }
.feather-library-card-list .feather-library-progress-col { flex: 0 0 160px; margin-top: 0; }
.feather-library-card-title { font-weight: 600; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.feather-library-card-author { font-size: 0.8em; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.feather-library-progress-col {
  margin-top: auto; /* empurra barra+%+meta juntos pro fim do card, logo acima do botão — não importa quanto texto tem acima (título/autor) */
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.feather-library-bar { height: 6px; border-radius: 3px; background: var(--background-modifier-border); overflow: hidden; }
.feather-library-bar-fill { height: 100%; background: var(--interactive-accent); }
.feather-library-percent { font-size: 0.75em; color: var(--text-muted); }
.feather-library-plan { font-size: 0.75em; color: var(--text-muted); }
.feather-library-plan.feather-plan-overdue { color: var(--text-error); font-weight: 600; }
.feather-library-plan.feather-plan-done { color: var(--text-success); }
.feather-library-status {
  display: inline-block;
  align-self: flex-start;
  font-size: 0.7em;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 10px;
  margin-bottom: 2px;
}
.feather-status-ontrack { background: var(--background-modifier-border); color: var(--text-normal); }
.feather-status-ahead { background: var(--color-green, var(--text-success)); color: var(--text-on-accent, #fff); }
.feather-status-behind { background: var(--color-red, var(--text-error)); color: var(--text-on-accent, #fff); }
.feather-status-done { background: var(--interactive-accent); color: var(--text-on-accent, #fff); }
.feather-library-goal-btn {
  align-self: flex-start;
  margin-top: 6px; /* o bloco de progresso acima já se encarrega de ficar colado no fim do card — o botão só segue logo depois */
  font-size: 0.75em;
  background: none;
  border: 1px solid var(--background-modifier-border);
  border-radius: 4px;
  padding: 2px 6px;
  color: var(--text-muted);
  cursor: pointer;
}
.feather-library-card-list .feather-library-goal-btn { margin-top: 0; margin-left: auto; align-self: center; flex: 0 0 auto; }
.feather-library-goal-btn:hover { color: var(--text-normal); border-color: var(--text-muted); }
`;
}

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
    injectLibraryStyles();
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

    const controls = header.createDiv({ attr: { style: "display:flex; gap:8px; align-items:center;" } });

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
      bar.createDiv({ cls: "feather-library-bar-fill" }).style.width = `${book.percent}%`;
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
    await this.app.fileManager.processFrontMatter(book.file, (fm) => {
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
