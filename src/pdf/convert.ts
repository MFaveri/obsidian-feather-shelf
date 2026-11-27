// Orquestra o pipeline completo: bytes do .pdf -> markdown final (texto puro).
// Única dependência de runtime empacotada no projeto (pdfjs-dist) — ver
// PLANO.md §3.3 pra justificativa (reimplementar extração de texto de PDF
// não compensa; tudo o resto do projeto continua sem dependências).

import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  assembleMarkdown,
  buildFrontmatter,
  buildTocFromHeadings,
  escapeMdInline,
  sha256Hex,
  type ConvertedBook,
} from "../shared";

export type { ConvertedBook };

interface TextItemLike {
  str: string;
  hasEOL: boolean;
  transform: number[]; // [a,b,c,d,e,f] — f (índice 5) é a posição vertical da linha de base
  height: number;
}

interface LineInfo {
  text: string;
  y: number;
  height: number;
}

/** Reconstrói parágrafos a partir dos itens de texto de uma página.
 *  PDF não tem noção de parágrafo — é heurística, combinando dois sinais:
 *  (1) pontuação de fim de frase no fim da linha, e (2) salto vertical
 *  grande entre uma linha e a próxima (indica caixa de texto diferente —
 *  comum em slides/apresentações, onde título/bullets não têm pontuação
 *  final nenhuma, então o sinal (1) sozinho juntaria tudo num parágrafo só).
 *  Funciona bem pra prosa E pra slides; diálogos/tabelas podem sair
 *  imperfeitos — é o mesmo tipo de limitação de qualquer extrator de PDF. */
function reconstructParagraphs(items: TextItemLike[]): string[] {
  const lines: LineInfo[] = [];
  let current = "";
  let lineY: number | null = null;
  let lineHeight = 10;
  for (const it of items) {
    if (lineY === null) {
      lineY = it.transform?.[5] ?? 0;
      lineHeight = it.height || 10;
    }
    current += it.str;
    if (it.hasEOL) {
      lines.push({ text: current, y: lineY, height: lineHeight });
      current = "";
      lineY = null;
    }
  }
  if (current) lines.push({ text: current, y: lineY ?? 0, height: lineHeight });

  const paragraphs: string[] = [];
  let buffer = "";
  let bufferEndsSentence = false;
  let prevY: number | null = null;
  let prevHeight = 10;

  for (const rawLine of lines) {
    const text = rawLine.text.replace(/\s+/g, " ").trim();
    if (!text) continue;

    const gap = prevY === null ? 0 : Math.abs(prevY - rawLine.y);
    const bigGap = prevY !== null && gap > prevHeight * 1.6;
    const shouldBreak = buffer !== "" && (bufferEndsSentence || bigGap);

    if (shouldBreak) {
      paragraphs.push(buffer);
      buffer = text;
    } else {
      buffer = buffer ? `${buffer} ${text}` : text;
    }

    bufferEndsSentence = /[.?!"'”’:)]$/.test(text);
    prevY = rawLine.y;
    prevHeight = rawLine.height || prevHeight;
  }
  if (buffer) paragraphs.push(buffer);
  return paragraphs;
}

// Títulos que o PowerPoint/Word/etc. gravam como padrão nos metadados quando
// ninguém digita um título de verdade — se bater, o nome do arquivo (bem
// mais informativo) é usado em vez do metadado inútil.
const PLACEHOLDER_TITLE_RE =
  /^(apresentação\s*(do\s*powerpoint)?\d*|powerpoint\s*presentation\d*|presentation\d*|slide\d*|document\d*|documento\d*)$/i;

function isPlaceholderTitle(title: string): boolean {
  return PLACEHOLDER_TITLE_RE.test(title.trim());
}

interface FlatOutlineEntry {
  title: string;
  pageIndex: number; // 0-indexed
}

// Tipo próprio pro nó de outline, em vez do `items: any[]` que o próprio
// pdfjs-dist usa na sua definição recursiva (limitação do gerador de tipos
// deles, não algo que vale a pena herdar aqui) — mesma forma real, sem `any`.
interface PdfOutlineNode {
  title: string;
  dest: string | unknown[] | null;
  items: PdfOutlineNode[];
}

async function flattenOutline(doc: pdfjsLib.PDFDocumentProxy, items: PdfOutlineNode[]): Promise<FlatOutlineEntry[]> {
  const result: FlatOutlineEntry[] = [];
  for (const item of items) {
    let pageIndex: number | null = null;
    try {
      let dest: unknown = item.dest;
      if (typeof dest === "string") dest = await doc.getDestination(dest);
      if (Array.isArray(dest) && dest[0] != null) {
        pageIndex = await doc.getPageIndex(dest[0] as Parameters<pdfjsLib.PDFDocumentProxy["getPageIndex"]>[0]);
      }
    } catch {
      // destino não resolvível (ação externa, etc.) — ignora essa entrada
    }
    if (pageIndex != null && item.title) {
      result.push({ title: String(item.title).trim(), pageIndex });
    }
    if (item.items?.length) {
      result.push(...(await flattenOutline(doc, item.items)));
    }
  }
  return result;
}

export async function convertPdf(bytes: Uint8Array, sourceName: string): Promise<ConvertedBook> {
  // Precisa ser calculado ANTES do getDocument: o pdfjs transfere (detach) o
  // ArrayBuffer original pro worker, então usar `bytes` depois disso falha
  // com "detached ArrayBuffer".
  const bookId = await sha256Hex(bytes);

  const doc = await pdfjsLib.getDocument({ data: bytes }).promise;

  const meta = await doc.getMetadata().catch(() => null);
  const info = (meta?.info ?? {}) as Record<string, unknown>;
  const metaTitle = typeof info.Title === "string" ? info.Title.trim() : "";
  const fallbackTitle = sourceName.replace(/\.pdf$/i, "");
  const title = metaTitle && !isPlaceholderTitle(metaTitle) ? metaTitle : fallbackTitle;
  const author = (typeof info.Author === "string" && info.Author.trim()) || "Autor desconhecido";

  const outlineRaw = await doc.getOutline().catch(() => null);
  const outline = outlineRaw ? await flattenOutline(doc, outlineRaw) : [];
  const headingsByPage = new Map<number, string[]>();
  for (const entry of outline) {
    const list = headingsByPage.get(entry.pageIndex) ?? [];
    list.push(entry.title);
    headingsByPage.set(entry.pageIndex, list);
  }

  const parts: string[] = [];
  const sentenceCounter = { value: 1 };
  let anyTextFound = false;

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    if (content.items.length) anyTextFound = true;

    for (const h of headingsByPage.get(p - 1) ?? []) {
      parts.push(`\n\n## ${escapeMdInline(h)}\n\n`);
    }

    // Marcador de página: aqui é a quebra de página REAL do PDF (não um
    // proxy como no EPUB) — a granularidade mais fina possível pro
    // "retomar leitura" nesse formato.
    parts.push(`\n###### p. ${p}\n^p${p}\n`);

    const paragraphs = reconstructParagraphs(content.items as TextItemLike[]);
    for (const para of paragraphs) {
      const id = `s${sentenceCounter.value++}`;
      parts.push(`\n\n${escapeMdInline(para)} ^${id}\n\n`);
    }

    page.cleanup();
  }

  if (!anyTextFound) {
    throw new Error(
      "Este PDF não tem texto extraível — provavelmente é escaneado (só imagem). OCR está fora do escopo atual do Feathershelf."
    );
  }

  const body = parts.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  // Mesma lógica do EPUB: block ref único por heading, índice construído a
  // partir do corpo real — evita títulos de outline repetidos ambiguando
  // o link (acontece com certa frequência em PDFs com outline genérico,
  // tipo vários capítulos chamados "Seção").
  const { body: finalBody, tocMarkdown, chapterCount } = buildTocFromHeadings(body);
  const effectiveTocMarkdown = outline.length
    ? tocMarkdown
    : "_Este PDF não trouxe um índice/outline estruturado no arquivo original._";

  const frontmatter = buildFrontmatter({ sourceName, format: "pdf", bookId, title, author });
  const markdown = assembleMarkdown({ frontmatter, title, tocMarkdown: effectiveTocMarkdown, body: finalBody });

  return {
    title,
    author,
    markdown,
    pageCount: doc.numPages,
    chapterCount,
  };
}
