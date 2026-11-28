import { App, Notice, Platform, Plugin, PluginSettingTab, Setting, TFile, normalizePath, type SettingDefinitionItem } from "obsidian";
import { convertEpub } from "./epub/convert";
import { convertToEpubViaCalibre, findCalibre } from "./calibre/bridge";
import { ReadingTracker, isFeatherBook } from "./reading";
import { BookView, BOOK_VIEW_TYPE, openBookView } from "./reader/BookView";
import { LibraryView, LIBRARY_VIEW_TYPE } from "./library/LibraryView";
import { decodeBase64Text, type ConvertedBook } from "./shared";
import { PDF_WORKER_B64 } from "./pdf/embedded-assets";

interface FeathershelfSettings {
  destinationFolder: string; // pasta no vault onde os livros convertidos são criados
  convertImagesToTextArt: boolean; // ilustrações de EPUB virarem arte de texto (Brailliant) em vez de serem descartadas
  imageArtColumns: number; // largura (em caracteres) de cada ilustração convertida
  maxImagesPerBook: number; // 0 = sem limite — é opt-in, então quem liga a conversão já sabe do trade-off de tamanho
  libraryLayoutMode: "grid" | "list"; // preferência de visualização da estante — lembrada entre sessões
}

const DEFAULT_SETTINGS: FeathershelfSettings = {
  destinationFolder: "",
  convertImagesToTextArt: false,
  imageArtColumns: 220,
  maxImagesPerBook: 0,
  libraryLayoutMode: "grid",
};

type Converter = (bytes: Uint8Array, sourceName: string) => Promise<ConvertedBook>;
type ConverterSupplier = () => Promise<Converter>;

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "-").trim().slice(0, 150) || "Livro sem título";
}

export default class FeathershelfPlugin extends Plugin {
  settings!: FeathershelfSettings;
  private pdfConvertCache: Converter | null = null;

  async onload() {
    await this.loadSettings();

    this.registerView(BOOK_VIEW_TYPE, (leaf) => new BookView(leaf));
    this.registerView(LIBRARY_VIEW_TYPE, (leaf) => new LibraryView(leaf, this));

    this.addCommand({
      id: "open-library-view",
      name: "Abrir estante de livros",
      callback: () => void this.openLibraryView(),
    });

    this.addCommand({
      id: "open-book-view",
      name: "Abrir em modo de leitura (paginado)",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !isFeatherBook(this.app, file)) return false;
        if (checking) return true;
        void openBookView(this.app, file);
        return true;
      },
    });

    // Mesmo comando, acessível pelo menu de contexto — botão direito no
    // explorador de arquivos OU dentro do editor de um livro já convertido.
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile) || !isFeatherBook(this.app, file)) return;
        menu.addItem((item) =>
          item
            .setTitle("Abrir em modo de leitura (paginado)")
            .setIcon("book-open")
            .setSection("feathershelf")
            .onClick(() => void openBookView(this.app, file))
        );
      })
    );
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, _editor, info) => {
        const file = info.file;
        if (!file || !isFeatherBook(this.app, file)) return;
        menu.addItem((item) =>
          item
            .setTitle("Abrir em modo de leitura (paginado)")
            .setIcon("book-open")
            .setSection("feathershelf")
            .onClick(() => void openBookView(this.app, file))
        );
      })
    );

    this.addCommand({
      id: "convert-epub-to-book",
      name: "Converter EPUB em livro leve",
      callback: () => this.pickAndConvert(".epub", async () => this.epubConverter()),
    });

    this.addCommand({
      id: "convert-pdf-to-book",
      name: "Converter PDF em livro leve",
      callback: () => this.pickAndConvert(".pdf", () => this.loadPdfEngine()),
    });

    // Calibre só existe como binário de desktop — nem registra o comando
    // no Obsidian Mobile, pra não oferecer algo que vai falhar na certa.
    if (Platform.isDesktopApp) {
      this.addCommand({
        id: "convert-other-format-via-calibre",
        name: "Converter outro formato (MOBI/AZW3/FB2/DOCX) via Calibre",
        callback: () => this.pickAndConvertViaCalibre(),
      });
    }

    this.addSettingTab(new FeathershelfSettingTab(this.app, this));

    this.addRibbonIcon("library", "Abrir estante de livros", () => void this.openLibraryView());

    new ReadingTracker(this).register();
  }

  async loadSettings() {
    const loaded = (await this.loadData()) as Partial<FeathershelfSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded ?? {});
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  private async openLibraryView() {
    const existing = this.app.workspace.getLeavesOfType(LIBRARY_VIEW_TYPE);
    if (existing.length) {
      // `setActiveLeaf` (não `revealLeaf`, que só existe a partir do Obsidian
      // 1.7.2 — mais novo que o nosso minAppVersion) faz o mesmo trabalho
      // aqui: traz a aba já aberta pra frente e foca nela.
      this.app.workspace.setActiveLeaf(existing[0], { focus: true });
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: LIBRARY_VIEW_TYPE, active: true });
  }

  // Converter de EPUB, com as opções de imagem lidas das configurações do
  // plugin no momento da conversão (não no load) — assim mudar a opção não
  // exige recarregar o plugin.
  private epubConverter(): Converter {
    return (bytes, sourceName) =>
      convertEpub(bytes, sourceName, {
        convertImages: this.settings.convertImagesToTextArt,
        imageArtColumns: this.settings.imageArtColumns,
        maxImages: this.settings.maxImagesPerBook,
      });
  }

  // O pdfjs-dist (única dependência externa do projeto, ~400KB minificado)
  // NÃO é importado no topo do arquivo — isso faria todo usuário pagar o
  // custo de parse/execução a cada abertura do Obsidian, mesmo quem nunca
  // usa a conversão de PDF. Em vez de um arquivo solto no disco (o
  // instalador oficial do Community Plugins só baixa manifest.json/main.js/
  // styles.css de um release — qualquer outro arquivo nunca chegaria no
  // disco de quem instala por ali, achado real do review da diretoria),
  // ele e o worker vêm embutidos como texto base64 dentro do próprio
  // main.js (ver esbuild.config.mjs) — decodificados e transformados num
  // Blob URL só na primeira vez que o comando de PDF roda de verdade, e
  // ficam em cache depois disso pra não repetir o trabalho.
  private async loadPdfEngine(): Promise<Converter> {
    if (this.pdfConvertCache) return this.pdfConvertCache;

    const workerUrl: string = URL.createObjectURL(
      new Blob([decodeBase64Text(PDF_WORKER_B64)], { type: "text/javascript" })
    );
    const engine = await import("./pdf/engine-entry");
    engine.configureWorker(workerUrl);

    this.pdfConvertCache = engine.convertPdf;
    return engine.convertPdf;
  }

  private pickAndConvert(accept: string, getConverter: ConverterSupplier) {
    const input = createEl("input", { type: "file", attr: { accept } });
    input.setCssStyles({ display: "none" });
    document.body.appendChild(input);
    input.addEventListener("change", () => {
      void (async () => {
        const file = input.files?.[0];
        document.body.removeChild(input);
        if (!file) return;
        const bytes = new Uint8Array(await file.arrayBuffer());
        await this.convertAndSave(bytes, file.name, getConverter);
      })();
    });
    input.click();
  }

  // Formatos que o Calibre entende mas a gente não parseia direto — ele
  // converte pra EPUB primeiro, e daí reusamos o pipeline de EPUB normal.
  private pickAndConvertViaCalibre() {
    const input = createEl("input", { type: "file", attr: { accept: ".mobi,.azw,.azw3,.fb2,.docx" } });
    input.setCssStyles({ display: "none" });
    document.body.appendChild(input);
    input.addEventListener("change", () => {
      void (async () => {
        // Anotação de tipo na variável (não `as`) — o Electron injeta
        // `.path` em todo `File` vindo de um `<input type=file>`, mas como
        // isso é opcional, `File` já é atribuível à interseção sem conversão
        // nenhuma: um `as` aqui seria descartado como "assertion unnecessary".
        const file: (File & { path?: string }) | undefined = input.files?.[0];
        document.body.removeChild(input);
        if (!file) return;
        await this.convertViaCalibreAndSave(file);
      })();
    });
    input.click();
  }

  private async convertViaCalibreAndSave(file: File & { path?: string }) {
    // O Electron anexa `.path` (caminho real em disco) a File vindo de um
    // <input type=file> — é assim que conseguimos passar o arquivo pro
    // `ebook-convert`, que só aceita caminho de arquivo, não bytes.
    const inputPath = file.path;
    if (!inputPath) {
      new Notice('Não consegui localizar o caminho do arquivo no disco — esse comando só funciona no Obsidian para computador.');
      return;
    }
    const notice = new Notice("Procurando o Calibre instalado...", 0);
    try {
      const calibreBin = await findCalibre();
      if (!calibreBin) {
        notice.hide();
        new Notice(
          'Calibre não encontrado. Instale em calibre-ebook.com e tente de novo — o Feathershelf usa o "ebook-convert" dele pra ler MOBI/AZW3/FB2/DOCX.',
          10000
        );
        return;
      }
      notice.setMessage(`Convertendo "${file.name}" com o Calibre (pode levar um minuto)...`);
      const epubBytes = await convertToEpubViaCalibre(calibreBin, inputPath);
      notice.hide();
      await this.convertAndSave(epubBytes, file.name, async () => this.epubConverter());
    } catch (e) {
      notice.hide();
      console.error(`Feathershelf: falha ao converter "${file.name}" via Calibre`, e);
      new Notice(`Falha ao converter "${file.name}" via Calibre: ${e instanceof Error ? e.message : e}`, 8000);
    }
  }

  private async convertAndSave(bytes: Uint8Array, sourceName: string, getConverter: ConverterSupplier) {
    const notice = new Notice(`Convertendo "${sourceName}"...`, 0);
    try {
      const convert = await getConverter();
      const result = await convert(bytes, sourceName);

      const folder = this.settings.destinationFolder
        ? normalizePath(this.settings.destinationFolder)
        : "";
      if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
        await this.app.vault.createFolder(folder).catch(() => {});
      }
      const baseName = sanitizeFileName(result.title);
      let path = normalizePath(`${folder ? folder + "/" : ""}${baseName}.md`);
      let suffix = 1;
      while (this.app.vault.getAbstractFileByPath(path)) {
        path = normalizePath(`${folder ? folder + "/" : ""}${baseName} (${++suffix}).md`);
      }

      const created = await this.app.vault.create(path, result.markdown);
      notice.hide();
      new Notice(
        `"${result.title}" convertido: ${result.pageCount} páginas, ${result.chapterCount} capítulos no índice.`,
        6000
      );
      const leaf = this.app.workspace.getLeaf(true);
      await leaf.openFile(created);
    } catch (e) {
      notice.hide();
      console.error(`Feathershelf: falha ao converter "${sourceName}"`, e);
      new Notice(`Falha ao converter "${sourceName}": ${e instanceof Error ? e.message : e}`, 8000);
    }
  }
}

class FeathershelfSettingTab extends PluginSettingTab {
  plugin: FeathershelfPlugin;
  constructor(app: App, plugin: FeathershelfPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions(): SettingDefinitionItem<keyof FeathershelfSettings>[] {
    return [
      {
        name: "Pasta de destino",
        desc: "Onde os livros convertidos são criados dentro do vault. Vazio = raiz do vault.",
        control: {
          type: "text",
          key: "destinationFolder",
          defaultValue: DEFAULT_SETTINGS.destinationFolder,
          placeholder: "Livros",
        },
      },
      {
        name: "Converter ilustrações do EPUB em arte de texto",
        desc: 'Usa o conversor do plugin irmão Brailliant (embutido, não precisa tê-lo instalado) pra transformar capa/ilustrações em Braille Unicode no próprio arquivo, em vez de simplesmente descartá-las. Desligado por padrão: aumenta o tamanho da nota, e livros com muitas imagens decorativas podem não valer o espaço.',
        control: {
          type: "toggle",
          key: "convertImagesToTextArt",
          defaultValue: DEFAULT_SETTINGS.convertImagesToTextArt,
        },
      },
      {
        name: "Largura da arte de texto (colunas)",
        desc: "Mais colunas = mais detalhe, mas cada ilustração ocupa mais espaço no arquivo final.",
        control: {
          type: "number",
          key: "imageArtColumns",
          defaultValue: DEFAULT_SETTINGS.imageArtColumns,
          min: 1,
        },
      },
      {
        name: "Máximo de ilustrações convertidas por livro",
        desc: "0 = sem limite. Só importa pra livros com centenas de imagens (gibis, livros infantis muito ilustrados) — acima do limite, a ilustração extra mantém o texto alternativo em vez de virar arte.",
        control: {
          type: "number",
          key: "maxImagesPerBook",
          defaultValue: DEFAULT_SETTINGS.maxImagesPerBook,
          min: 0,
        },
      },
    ];
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Pasta de destino")
      .setDesc("Onde os livros convertidos são criados dentro do vault. Vazio = raiz do vault.")
      .addText((t) =>
        t
          .setPlaceholder("Livros")
          .setValue(this.plugin.settings.destinationFolder)
          .onChange(async (v) => {
            this.plugin.settings.destinationFolder = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Converter ilustrações do EPUB em arte de texto")
      .setDesc(
        'Usa o conversor do plugin irmão Brailliant (embutido, não precisa tê-lo instalado) pra transformar capa/ilustrações em Braille Unicode no próprio arquivo, em vez de simplesmente descartá-las. Desligado por padrão: aumenta o tamanho da nota, e livros com muitas imagens decorativas podem não valer o espaço.'
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.convertImagesToTextArt).onChange(async (v) => {
          this.plugin.settings.convertImagesToTextArt = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Largura da arte de texto (colunas)")
      .setDesc("Mais colunas = mais detalhe, mas cada ilustração ocupa mais espaço no arquivo final.")
      .addText((t) =>
        t.setValue(String(this.plugin.settings.imageArtColumns)).onChange(async (v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n > 0) {
            this.plugin.settings.imageArtColumns = n;
            await this.plugin.saveSettings();
          }
        })
      );

    new Setting(containerEl)
      .setName("Máximo de ilustrações convertidas por livro")
      .setDesc(
        "0 = sem limite. Só importa pra livros com centenas de imagens (gibis, livros infantis muito ilustrados) — acima do limite, a ilustração extra mantém o texto alternativo em vez de virar arte."
      )
      .addText((t) =>
        t.setValue(String(this.plugin.settings.maxImagesPerBook)).onChange(async (v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n >= 0) {
            this.plugin.settings.maxImagesPerBook = n;
            await this.plugin.saveSettings();
          }
        })
      );
  }
}
