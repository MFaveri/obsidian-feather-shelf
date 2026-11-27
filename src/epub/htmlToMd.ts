// Conversor HTML -> Markdown feito à mão, sem dependências (ex: Turndown).
// Cobre o subconjunto de HTML que aparece em >95% dos EPUBs reais:
// p, h1-h6, em/i, strong/b, blockquote, ul/ol/li, a, img, br, hr, table simples.

import { escapeMdInline } from "../shared";

function collapseWhitespace(s: string): string {
  return s.replace(/[ \t\n\r\f\v]+/g, " ");
}

const BLOCK_TAGS = new Set([
  "p", "div", "section", "article", "blockquote", "ul", "ol", "li",
  "h1", "h2", "h3", "h4", "h5", "h6", "table", "tr", "hr", "br",
]);

export interface PendingImage {
  token: string;
  href: string;
  alt: string;
}

interface WalkCtx {
  listDepth: number;
  orderedCounters: number[];
  inBlockquote: boolean;
  fragmentTitles?: Map<string, string>; // id/name -> título do capítulo, pra inserir "## Título" no lugar certo
  consumedFragments: Set<string>;
  sentenceCounter?: { value: number }; // contador global (não reseta por capítulo) pros block refs ^sN dos parágrafos
  collectImages?: boolean; // true = emite um marcador pra conversão posterior em arte de texto (Brailliant)
  pendingImages?: PendingImage[];
}

function walk(node: Node, ctx: WalkCtx): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent || "";
    return escapeMdInline(collapseWhitespace(text));
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";

  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  if (tag === "script" || tag === "style" || tag === "head") return "";

  // Muitos EPUBs (ex: os gerados pelo Project Gutenberg) agrupam vários
  // capítulos num único arquivo HTML, marcando o início de cada um com
  // uma âncora (id ou <a name="...">). Detectamos isso aqui e injetamos
  // o heading de capítulo certo na posição certa do documento.
  const elId = el.getAttribute("id") || (tag === "a" ? el.getAttribute("name") : null);
  let headingPrefix = "";
  if (elId && ctx.fragmentTitles?.has(elId) && !ctx.consumedFragments.has(elId)) {
    ctx.consumedFragments.add(elId);
    headingPrefix = `\n\n## ${collapseWhitespace(ctx.fragmentTitles.get(elId)!).trim()}\n\n`;
  }

  if (tag === "img") {
    const alt = el.getAttribute("alt") || "imagem";
    const src = el.getAttribute("src") || "";
    if (ctx.collectImages && ctx.pendingImages && src) {
      const token = `FEATHER_IMG_${ctx.pendingImages.length}`;
      ctx.pendingImages.push({ token, href: src, alt: collapseWhitespace(alt) });
      return `${headingPrefix}\n%%${token}%%\n`;
    }
    // Sem conversão de imagens ligada (ou sem src resolvível): só um
    // marcador textual, sem nenhum binário.
    return `${headingPrefix}\n*[imagem: ${collapseWhitespace(alt)}]*\n`;
  }
  if (tag === "br") return `${headingPrefix}  \n`;
  if (tag === "hr") return `${headingPrefix}\n\n---\n\n`;

  const childrenText = (): string => {
    let out = "";
    el.childNodes.forEach((child) => {
      out += walk(child, ctx);
    });
    return out;
  };

  let result: string;
  switch (tag) {
    case "h1": result = `\n\n# ${childrenText().trim()}\n\n`; break;
    case "h2": result = `\n\n## ${childrenText().trim()}\n\n`; break;
    case "h3": result = `\n\n### ${childrenText().trim()}\n\n`; break;
    case "h4": result = `\n\n#### ${childrenText().trim()}\n\n`; break;
    case "h5": result = `\n\n##### ${childrenText().trim()}\n\n`; break;
    case "h6": result = `\n\n###### ${childrenText().trim()}\n\n`; break;
    case "strong":
    case "b": {
      const inner = childrenText().trim();
      result = inner ? `**${inner}**` : "";
      break;
    }
    case "em":
    case "i": {
      const inner = childrenText().trim();
      result = inner ? `*${inner}*` : "";
      break;
    }
    case "a": {
      // Links apontavam pra arquivos internos do EPUB, que não existem mais
      // na nota final — mantemos só o texto do link.
      result = childrenText();
      break;
    }
    case "blockquote": {
      const inner = childrenText().trim();
      const quoted = inner
        .split("\n")
        .map((l) => (l.trim() ? `> ${l.trim()}` : ">"))
        .join("\n");
      result = `\n\n${quoted}\n\n`;
      break;
    }
    case "ul":
    case "ol": {
      ctx.listDepth++;
      ctx.orderedCounters[ctx.listDepth] = 0;
      const items: string[] = [];
      el.childNodes.forEach((child) => {
        if (child.nodeType === Node.ELEMENT_NODE && (child as Element).tagName.toLowerCase() === "li") {
          items.push(walkListItem(child as Element, ctx, tag === "ol"));
        }
      });
      ctx.listDepth--;
      result = `\n\n${items.join("\n")}\n\n`;
      break;
    }
    case "table": {
      result = convertTable(el);
      break;
    }
    case "p": {
      // Cada parágrafo ganha seu próprio block ref (^sN). É isso que dá
      // granularidade fina pro "retomar leitura" — sem isso, o resume só
      // conseguiria voltar pro início do capítulo/página, não pro parágrafo
      // exato onde a leitura parou.
      const inner = childrenText().trim();
      if (!inner) {
        result = "";
      } else if (ctx.sentenceCounter) {
        const id = `s${ctx.sentenceCounter.value++}`;
        result = `\n\n${inner} ^${id}\n\n`;
      } else {
        result = `\n\n${inner}\n\n`;
      }
      break;
    }
    case "div":
    case "section":
    case "article": {
      const inner = childrenText().trim();
      result = inner ? `\n\n${inner}\n\n` : "";
      break;
    }
    default:
      result = childrenText();
  }
  return headingPrefix + result;
}

function walkListItem(li: Element, ctx: WalkCtx, ordered: boolean): string {
  const indent = "  ".repeat(Math.max(0, ctx.listDepth - 1));
  let marker = "-";
  if (ordered) {
    ctx.orderedCounters[ctx.listDepth] = (ctx.orderedCounters[ctx.listDepth] || 0) + 1;
    marker = `${ctx.orderedCounters[ctx.listDepth]}.`;
  }
  let text = "";
  li.childNodes.forEach((child) => {
    text += walk(child, ctx);
  });
  return `${indent}${marker} ${text.trim()}`;
}

function convertTable(table: Element): string {
  const rows: string[][] = [];
  table.querySelectorAll("tr").forEach((tr) => {
    const cells: string[] = [];
    tr.querySelectorAll("td, th").forEach((cell) => {
      cells.push(collapseWhitespace(cell.textContent || "").trim());
    });
    if (cells.length) rows.push(cells);
  });
  if (!rows.length) return "";
  const header = rows[0];
  const sep = header.map(() => "---");
  const lines = [
    `| ${header.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
    ...rows.slice(1).map((r) => `| ${r.join(" | ")} |`),
  ];
  return `\n\n${lines.join("\n")}\n\n`;
}

/** Converte o <body> de um XHTML de capítulo em markdown.
 *  `fragmentTitles` mapeia id/name de âncora -> título do capítulo do índice,
 *  pra inserir "## Título" no ponto exato onde aquele capítulo começa dentro
 *  do arquivo (comum em EPUBs que agrupam vários capítulos por arquivo HTML).
 *  A chave "" (fragmento vazio) cobre o caso do índice apontar pro arquivo
 *  inteiro, sem âncora — o heading vai no topo do conteúdo.
 *  `collectImages`: se true, `<img>` entra como marcador `%%FEATHER_IMG_N%%`
 *  em vez de texto alternativo — quem chama resolve depois (ver epub/convert.ts).
 */
export function htmlToMarkdown(
  doc: Document,
  fragmentTitles?: Map<string, string>,
  sentenceCounter?: { value: number },
  collectImages?: boolean
): { markdown: string; pendingImages: PendingImage[] } {
  const body = doc.body || doc.documentElement;
  const ctx: WalkCtx = {
    listDepth: 0,
    orderedCounters: [],
    inBlockquote: false,
    fragmentTitles,
    consumedFragments: new Set(),
    sentenceCounter,
    collectImages,
    pendingImages: [],
  };
  let out = "";
  const wholeFileTitle = fragmentTitles?.get("");
  if (wholeFileTitle) {
    out += `\n\n## ${collapseWhitespace(wholeFileTitle).trim()}\n\n`;
    ctx.consumedFragments.add("");
  }
  body.childNodes.forEach((child) => {
    out += walk(child, ctx);
  });
  // normaliza excesso de linhas em branco (no máx. 2 seguidas)
  return { markdown: out.replace(/\n{3,}/g, "\n\n").trim(), pendingImages: ctx.pendingImages ?? [] };
}
