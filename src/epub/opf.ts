// Parsing do "esqueleto" de um EPUB: container.xml -> content.opf -> manifest/spine/metadata.
// Usa DOMParser (nativo do browser/Electron) em vez de um parser XML estrito,
// porque EPUBs reais costumam ter XML levemente malformado e o DOMParser do
// browser é bem tolerante com isso.

export interface ManifestItem {
  id: string;
  href: string; // relativo à pasta do .opf
  mediaType: string;
  properties?: string;
}

export interface EpubMetadata {
  title: string;
  author: string;
}

export interface EpubSkeleton {
  opfDir: string; // pasta onde o .opf está, pra resolver hrefs relativos
  metadata: EpubMetadata;
  manifest: Map<string, ManifestItem>; // id -> item
  spine: string[]; // ids do manifest, em ordem de leitura
  tocId: string | null; // id do manifest apontando pro NCX (EPUB2) ou nav (EPUB3)
}

function dirname(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx + 1);
}

function resolveRelative(base: string, href: string): string {
  // resolução simples de "../" e "./" sem precisar da API URL (que exige host)
  const parts = (base + href).split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (part === "." || part === "") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

export async function parseContainerXml(bytes: Uint8Array): Promise<string> {
  const xml = new TextDecoder("utf-8").decode(bytes);
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const rootfile = doc.querySelector("rootfile");
  const fullPath = rootfile?.getAttribute("full-path");
  if (!fullPath) {
    throw new Error("container.xml não tem <rootfile full-path=...> — EPUB inválido.");
  }
  return fullPath;
}

export function parseOpf(xmlText: string, opfPath: string): EpubSkeleton {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const opfDir = dirname(opfPath);

  // dc:title/dc:creator podem vir com ou sem o prefixo "dc:" dependendo de
  // como o EPUB declara o namespace — buscar por localName é mais robusto
  // que um seletor CSS fixo.
  const findByLocalName = (localName: string): string | null => {
    const all = doc.getElementsByTagName("*");
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el.localName === localName && el.textContent?.trim()) {
        return el.textContent.trim();
      }
    }
    return null;
  };
  const title = findByLocalName("title") || "Livro sem título";
  const author = findByLocalName("creator") || "Autor desconhecido";

  const manifest = new Map<string, ManifestItem>();
  doc.querySelectorAll("manifest > item").forEach((el) => {
    const id = el.getAttribute("id");
    const href = el.getAttribute("href");
    const mediaType = el.getAttribute("media-type") || "";
    const properties = el.getAttribute("properties") || undefined;
    if (id && href) {
      manifest.set(id, { id, href: resolveRelative(opfDir, href), mediaType, properties });
    }
  });

  const spine: string[] = [];
  doc.querySelectorAll("spine > itemref").forEach((el) => {
    const idref = el.getAttribute("idref");
    // itemref sem linear="no" conta como conteúdo de leitura normal;
    // linear="no" costuma ser nota de rodapé/popup — pulamos por padrão.
    const linear = el.getAttribute("linear");
    if (idref && linear !== "no") spine.push(idref);
  });

  // EPUB3: a propriedade "nav" no manifest aponta pro nav.xhtml.
  // EPUB2: spine[toc] aponta pro id do .ncx.
  let tocId: string | null = null;
  for (const [id, item] of manifest) {
    if (item.properties?.includes("nav")) {
      tocId = id;
      break;
    }
  }
  if (!tocId) {
    tocId = doc.querySelector("spine")?.getAttribute("toc") || null;
  }

  return { opfDir, metadata: { title, author }, manifest, spine, tocId };
}
