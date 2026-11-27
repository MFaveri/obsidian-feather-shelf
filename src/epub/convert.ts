// Orquestra o pipeline completo: bytes do .epub -> markdown final (texto puro).

import { unzip } from "./zip";
import { parseContainerXml, parseOpf, type EpubSkeleton } from "./opf";
import { parseNavXhtml, parseNcx, type TocEntry } from "./toc";
import { htmlToMarkdown, type PendingImage } from "./htmlToMd";
import { assembleMarkdown, buildFrontmatter, buildTocFromHeadings, sha256Hex, type ConvertedBook } from "../shared";
import { DEFAULT_CONVERT_OPTIONS, imageToTextArt, probeImageSize, type ConvertOptions } from "../brailliant/converter";

export type { ConvertedBook };

export interface EpubConvertOptions {
  convertImages?: boolean; // false por padrão: ilustrações viram só "*[imagem: alt]*", sem binário nenhum
  imageArtColumns?: number; // largura (em caracteres) de cada ilustração convertida
  maxImages?: number; // teto de ilustrações convertidas por livro. 0 (padrão) = sem limite — é opt-in, então quem liga já sabe do trade-off de tamanho
}

// Imagem meramente decorativa (régua, espaçador, vinheta de 1px) não vale o
// custo de conversão nem o espaço no arquivo final. Dois tipos bem
// diferentes, tratados diferente:
// - "divisor" (régua/filete fininho): tem uma FUNÇÃO visual real no livro
//   (normalmente marca quebra de seção/cena) — vira um `---` nativo do
//   Markdown, que o Obsidian já renderiza como linha divisória, sem
//   precisar converter nada em arte ilegível.
// - "espaçador" (pixel/ícone microscópico, sem função visual nenhuma):
//   simplesmente desaparece, não deixa rastro nenhum.
const DIVIDER_HINT_RE = /\b(divider|rule|separator|hr)\b/i;
const SPACER_HINT_RE = /\b(spacer|blank|pixel|clear)\b/i;
// Nem todo filete/régua decorativa tem um nome de arquivo revelador (muitos
// EPUBs usam nomes genéricos tipo "img045.jpg"). Dimensão da imagem real
// pega o que o nome não pegou: uma linha fininha (proporção extrema) ou
// um ícone microscópico não tem detalhe nenhum pra reconstruir em Braille —
// só gastaria espaço com ruído ilegível.
const DECORATIVE_ASPECT_RATIO = 12; // ex: 600x40px = proporção 15 → provável régua
const DECORATIVE_MIN_DIMENSION = 12; // em pixels — abaixo disso é ícone/pixel, não ilustração

type DecorativeKind = "divider" | "spacer" | null;

function classifyByFilename(href: string): DecorativeKind {
  if (DIVIDER_HINT_RE.test(href)) return "divider";
  if (SPACER_HINT_RE.test(href)) return "spacer";
  return null;
}

function classifyByShape(width: number, height: number): DecorativeKind {
  const minSide = Math.min(width, height);
  const maxSide = Math.max(width, height);
  if (minSide < DECORATIVE_MIN_DIMENSION) return "spacer";
  const ratio = minSide > 0 ? maxSide / minSide : Infinity;
  if (ratio > DECORATIVE_ASPECT_RATIO) return "divider";
  return null;
}

function decorativeReplacement(kind: NonNullable<DecorativeKind>): string {
  return kind === "divider" ? "\n\n---\n\n" : "";
}

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
};

function mimeFromExt(href: string): string | null {
  const ext = href.split(".").pop()?.toLowerCase().split("?")[0];
  return ext ? MIME_BY_EXT[ext] ?? null : null;
}

/** Resolve um href relativo (o `src` de uma <img>, relativo ao XHTML onde
 *  ela está) contra o caminho completo dentro do ZIP do EPUB. EPUB não usa
 *  URLs de verdade aqui, só caminhos relativos simples — resolver à mão
 *  evita trazer um polyfill de URL só pra isso. */
function resolveRelativeHref(baseHref: string, relHref: string): string {
  if (/^([a-z]+:)?\/\//i.test(relHref) || relHref.startsWith("data:")) return relHref; // externo/data-uri — não resolve
  const stack = baseHref.split("/").slice(0, -1);
  for (const part of decodeURIComponent(relHref).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

/** Converte cada imagem pendente de um capítulo em arte de texto (Brailliant
 *  vendorizado — ver src/brailliant/) e devolve o markdown com os marcadores
 *  `%%FEATHER_IMG_N%%` já substituídos. Cada imagem é independente: uma
 *  falhar (formato não suportado, arquivo corrompido) não derruba o livro
 *  inteiro — vira um aviso textual no lugar da arte. Respeita `budget`
 *  (quantas conversões ainda cabem no teto do livro todo). */
async function resolvePendingImages(
  markdown: string,
  pendingImages: PendingImage[],
  files: Map<string, Uint8Array>,
  chapterHref: string,
  opts: ConvertOptions,
  budget: { remaining: number }
): Promise<string> {
  let out = markdown;
  for (const img of pendingImages) {
    const placeholder = `%%${img.token}%%`;
    // Teto esgotado: mantém o texto alternativo (nunca perde a referência
    // à imagem silenciosamente) — diferente de ser decorativa.
    if (budget.remaining <= 0) {
      out = out.replace(placeholder, `*[imagem: ${img.alt}]*`);
      continue;
    }
    const byFilename = classifyByFilename(img.href);
    if (byFilename) {
      out = out.replace(placeholder, decorativeReplacement(byFilename));
      continue;
    }
    const resolvedHref = resolveRelativeHref(chapterHref, img.href);
    const mime = mimeFromExt(resolvedHref);
    const bytes = mime ? files.get(resolvedHref) : undefined;
    if (!bytes || !mime) {
      out = out.replace(placeholder, `*[imagem: ${img.alt}]*`);
      continue;
    }
    try {
      const imgBuffer = bytes.slice().buffer as ArrayBuffer;
      // Checa a dimensão real ANTES de gastar o trabalho de converter —
      // pega filetes/réguas/ícones decorativos que o nome do arquivo não denunciou.
      const size = await probeImageSize(imgBuffer, mime);
      const byShape = classifyByShape(size.width, size.height);
      if (byShape) {
        out = out.replace(placeholder, decorativeReplacement(byShape));
        continue;
      }
      const result = await imageToTextArt(imgBuffer, mime, opts);
      budget.remaining--;
      const header = `<!-- img2text src="${resolvedHref}" cols=${result.columns} rows=${result.rows} mode=${opts.mode} baked=${!!result.colorHexLines} colorbits=16 -->`;
      let block = "```text-art\n" + header + "\n" + result.text;
      if (result.colorHexLines) block += "\n#COLORS#\n" + result.colorHexLines.join("\n");
      block += "\n```";
      out = out.replace(placeholder, block);
    } catch {
      // formato não suportado (ex: SVG puro) ou bytes corrompidos — não
      // trava o resto do livro, só perde a arte dessa ilustração específica
      out = out.replace(placeholder, `*[imagem: ${img.alt} — não converteu]*`);
    }
  }
  return out;
}

export async function convertEpub(
  bytes: Uint8Array,
  sourceName: string,
  opts: EpubConvertOptions = {}
): Promise<ConvertedBook> {
  const files = await unzip(bytes);

  const containerXml = files.get("META-INF/container.xml");
  if (!containerXml) throw new Error('"META-INF/container.xml" não encontrado — isso não é um EPUB válido.');
  const opfPath = await parseContainerXml(containerXml);

  const opfBytes = files.get(opfPath);
  if (!opfBytes) throw new Error(`O .opf declarado (${opfPath}) não existe dentro do EPUB.`);
  const opfText = new TextDecoder("utf-8").decode(opfBytes);
  const skeleton: EpubSkeleton = parseOpf(opfText, opfPath);

  // Índice: tenta nav.xhtml (EPUB3) antes, cai pra toc.ncx (EPUB2).
  let toc: TocEntry[] = [];
  if (skeleton.tocId) {
    const tocItem = skeleton.manifest.get(skeleton.tocId);
    if (tocItem) {
      const tocBytes = files.get(tocItem.href);
      if (tocBytes) {
        const tocText = new TextDecoder("utf-8").decode(tocBytes);
        toc = tocItem.mediaType.includes("ncx")
          ? parseNcx(tocText, tocItem.href)
          : parseNavXhtml(tocText, tocItem.href);
      }
    }
  }
  // mapa href (sem fragmento) -> título do capítulo, pra casar com o spine
  // Agrupa o índice por arquivo (sem fragmento), preservando o fragmento e a
  // ordem de leitura de cada entrada — é isso que permite localizar vários
  // capítulos dentro de um único arquivo HTML (comum em EPUBs do Project
  // Gutenberg, que empacotam o livro em poucos arquivos grandes).
  const tocByFile = new Map<string, { fragment: string; title: string }[]>();
  for (const entry of toc) {
    const [hrefNoFragment, fragment = ""] = entry.href.split("#");
    const list = tocByFile.get(hrefNoFragment) ?? [];
    list.push({ fragment, title: entry.title });
    tocByFile.set(hrefNoFragment, list);
  }

  const convertImages = opts.convertImages ?? false;
  const imageOpts: ConvertOptions = {
    ...DEFAULT_CONVERT_OPTIONS,
    columns: opts.imageArtColumns ?? DEFAULT_CONVERT_OPTIONS.columns,
  };
  const maxImages = opts.maxImages ?? 0; // 0 = sem limite
  const imageBudget = { remaining: maxImages > 0 ? maxImages : Infinity };

  const parser = new DOMParser();
  const parts: string[] = [];
  let pageNum = 0;
  // Contador global de parágrafos (^sN) — NÃO reseta por capítulo/arquivo,
  // pra cada parágrafo do livro ter um block ref único e servir de alvo
  // fino pro "retomar leitura" (ver src/reading.ts).
  const sentenceCounter = { value: 1 };

  for (const itemId of skeleton.spine) {
    const item = skeleton.manifest.get(itemId);
    if (!item) continue;
    const contentBytes = files.get(item.href);
    if (!contentBytes) continue; // referência quebrada — pula, não trava a conversão inteira

    pageNum++;
    const xhtml = new TextDecoder("utf-8").decode(contentBytes);
    const doc = parser.parseFromString(xhtml, "application/xhtml+xml");
    // se o XML veio malformado o parser gera um <parsererror>; tenta de novo como HTML
    const hasParserError = doc.getElementsByTagName("parsererror").length > 0;
    const finalDoc = hasParserError ? parser.parseFromString(xhtml, "text/html") : doc;

    const fragmentTitles = new Map<string, string>();
    for (const { fragment, title } of tocByFile.get(item.href) ?? []) {
      if (!fragmentTitles.has(fragment)) fragmentTitles.set(fragment, title);
    }

    parts.push(`\n###### p. ${pageNum}\n^p${pageNum}\n`);
    const { markdown: chapterMarkdown, pendingImages } = htmlToMarkdown(
      finalDoc,
      fragmentTitles,
      sentenceCounter,
      convertImages
    );
    const resolvedChapter = pendingImages.length
      ? await resolvePendingImages(chapterMarkdown, pendingImages, files, item.href, imageOpts, imageBudget)
      : chapterMarkdown;
    parts.push(resolvedChapter);
  }

  let body = parts.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  // Linhas que sobram só com espaço/quebra-de-linha forçada do markdown
  // (ex: um <br> solto fora de parágrafo, ou um <p>&nbsp;</p> usado como
  // espaçador visual no HTML original) — removidas antes de qualquer outra
  // normalização, pra não interferir no dedupe de heading abaixo.
  body = body.replace(/^[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
  // Muitos livros repetem o título do capítulo: uma vez no próprio HTML
  // (como heading nativo) e outra vez pelo heading que injetamos a partir
  // do índice. Quando os dois textos são idênticos e ficam colados, colapsa
  // pro primeiro só — evita ruído duplicado no Outline/índice.
  body = body.replace(/^## (.+)\n\n#{1,6} \1\s*\n\n/gm, "## $1\n\n");
  // Dá block ref único a cada heading de capítulo e monta o índice a partir
  // deles — garante que o índice reflete o corpo real e nunca ambiguia
  // títulos repetidos (ver buildTocFromHeadings em shared.ts).
  const { body: finalBody, tocMarkdown, chapterCount } = buildTocFromHeadings(body);

  const bookId = await sha256Hex(bytes);
  const frontmatter = buildFrontmatter({
    sourceName,
    format: "epub",
    bookId,
    title: skeleton.metadata.title,
    author: skeleton.metadata.author,
  });

  const markdown = assembleMarkdown({
    frontmatter,
    title: skeleton.metadata.title,
    tocMarkdown,
    body: finalBody,
  });

  return {
    title: skeleton.metadata.title,
    author: skeleton.metadata.author,
    markdown,
    pageCount: pageNum,
    chapterCount,
  };
}
