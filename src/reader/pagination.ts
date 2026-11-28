// Motor de paginação "tipo livro": usa o CSS multi-column do próprio
// navegador pra quebrar o conteúdo renderizado em páginas do tamanho exato
// do contêiner, em vez de reimplementar medição de texto na mão. Reflow
// (resize de janela, troca de fonte) é só recalcular — o navegador refaz o
// layout sozinho. Técnica validada num browser real antes de construir em
// cima (ver PLANO.md, Fase 5): 40 parágrafos -> 19 páginas num contêiner,
// 30 páginas num contêiner menor, âncoras de teste sempre caindo em
// páginas crescentes e consistentes nos dois casos.

// `Record<string, number>` (não uma `interface` com index signature) —
// `Object.entries()` infere o tipo do valor de forma mais confiável contra
// esse formato em toda versão do TypeScript; a interface com index
// signature já causou um fallback pro overload genérico `[string, any][]`
// nalgum ambiente de lint, cascateando em "unsafe" em todo uso de entries().
export type AnchorMap = Record<string, number>; // id (sem o prefixo "feather-") -> índice da página (0-based)

/** Troca cada marcador de block ref (^pN / ^sN / ^cN) por uma âncora HTML
 *  invisível, só na cópia em memória usada pra renderizar a view paginada
 *  — nunca toca o arquivo salvo no vault (o arquivo real mantém os block
 *  refs normais, que é o que o "Ir para capítulo"/resume do modo normal
 *  continuam usando). */
export function injectAnchors(markdown: string): string {
  return markdown
    .replace(/^\^(p\d+)\s*$/gm, '<span id="feather-$1"></span>')
    .replace(/(^|\s)\^([sc]\d+)\s*$/gm, (_m, lead: string, id: string) => `${lead}<span id="feather-${id}"></span>`);
}

/** Mede, depois do conteúdo já renderizado dentro de `flowEl` (com
 *  column-width = largura da página), quantas páginas existem e em qual
 *  página cada âncora caiu. Precisa ser chamado de novo sempre que o
 *  tamanho do contêiner ou a fonte mudar — a quebra de página muda. */
export function measurePages(flowEl: HTMLElement, pageWidth: number): { totalPages: number; anchorMap: AnchorMap } {
  const totalPages = pageWidth > 0 ? Math.max(1, Math.round(flowEl.scrollWidth / pageWidth)) : 1;
  const anchorMap: AnchorMap = {};
  const flowRect = flowEl.getBoundingClientRect();
  flowEl.querySelectorAll('[id^="feather-"]').forEach((el) => {
    const rect = el.getBoundingClientRect();
    const relLeft = rect.left - flowRect.left + flowEl.scrollLeft;
    const page = Math.max(0, Math.min(totalPages - 1, Math.floor(relLeft / pageWidth)));
    const id = el.id.replace(/^feather-/, "");
    anchorMap[id] = page;
  });
  return { totalPages, anchorMap };
}

/** Acha, dado o block id salvo em feather-last-pos (ex: "^s142"), a
 *  página exata — ou null se esse bloco não existir no mapa (não devia
 *  acontecer em condições normais; proteção defensiva). */
export function pageForBlockId(anchorMap: AnchorMap, blockId: string): number | null {
  const bare = blockId.replace(/^\^/, "");
  return bare in anchorMap ? anchorMap[bare] : null;
}

/** Caminho inverso: dado a página atual, acha o block id "mais perto do
 *  topo" daquela página — usado pra salvar a posição de leitura enquanto
 *  o usuário vira página (mesmo espírito do nearestResumeBlock em
 *  reading.ts, só que operando sobre página em vez de linha). */
export function blockIdForPage(anchorMap: AnchorMap, page: number): string | null {
  let best: { id: string; page: number } | null = null;
  // `Object.keys()` + indexação explícita em vez de `Object.entries()` —
  // ver o mesmo comentário em reading.ts: nem todo ambiente de lint/TS
  // resolve a sobrecarga genérica de `Object.entries()`.
  for (const id of Object.keys(anchorMap)) {
    const p: number = anchorMap[id];
    if (p <= page && (!best || p > best.page)) best = { id, page: p };
  }
  return best ? `^${best.id}` : null;
}
