// Extração do índice (TOC) de um EPUB: nav.xhtml (EPUB3) ou toc.ncx (EPUB2).

export interface TocEntry {
  title: string;
  href: string; // relativo à pasta do .opf, pode ter #fragmento
}

function dirname(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx + 1);
}

// Alguns índices marcam número e título do capítulo em elementos filhos
// separados dentro do mesmo <a> (ex: <span>CHAPTER 1</span><span>Título</span>
// sem espaço entre eles no HTML). Usar só `.textContent` cola os dois sem
// espaço ("CHAPTER 1Título"); juntamos nó-a-nó com espaço pra evitar isso.
function extractSpacedText(el: Element): string {
  const parts: string[] = [];
  el.childNodes.forEach((node) => {
    const t = (node.textContent || "").replace(/\s+/g, " ").trim();
    if (t) parts.push(t);
  });
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function resolveRelative(base: string, href: string): string {
  const parts = (base + href).split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (part === "." || part === "") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

export function parseNavXhtml(xmlText: string, navPath: string): TocEntry[] {
  const doc = new DOMParser().parseFromString(xmlText, "text/html");
  const navDir = dirname(navPath);
  let navEl: Element | null = null;
  doc.querySelectorAll("nav").forEach((n) => {
    const type = n.getAttribute("epub:type") || n.getAttributeNS("*", "type");
    if (!navEl && (type === "toc" || type?.includes("toc"))) navEl = n;
  });
  if (!navEl) navEl = doc.querySelector("nav"); // fallback: primeiro <nav> encontrado

  const entries: TocEntry[] = [];
  navEl?.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href");
    const title = extractSpacedText(a);
    if (href && title) {
      entries.push({ title, href: resolveRelative(navDir, href) });
    }
  });
  return entries;
}

export function parseNcx(xmlText: string, ncxPath: string): TocEntry[] {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const ncxDir = dirname(ncxPath);
  const entries: TocEntry[] = [];
  doc.querySelectorAll("navPoint").forEach((np) => {
    // só os navPoints de topo-level diretos já cobrem a maioria dos casos de
    // capítulo; navPoints aninhados (sub-seções) também entram, na ordem do
    // documento, o que já dá uma lista plana razoável pro índice.
    const labelEl = np.querySelector("navLabel > text");
    const label = labelEl ? extractSpacedText(labelEl) : null;
    const src = np.querySelector("content")?.getAttribute("src");
    if (label && src) {
      entries.push({ title: label, href: resolveRelative(ncxDir, src) });
    }
  });
  return entries;
}
