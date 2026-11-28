// Utilidades compartilhadas entre os conversores (EPUB, PDF, ...).

/** Decodifica uma string base64 pro texto UTF-8 original — usado pra
 *  "desembrulhar" o pdfjs-dist/worker embutidos em main.js (ver
 *  esbuild.config.mjs e main.ts: loadPdfEngine()). Passa por `TextDecoder`
 *  em vez de só `atob()` puro, pra decodificar corretamente qualquer
 *  caractere multi-byte que o código minificado contenha. */
export function decodeBase64Text(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

// A própria API do Obsidian tipa `FrontMatterCache` como `[key: string]: any`
// — qualquer leitura direta de uma chave dinâmica do frontmatter "vaza"
// `any` pro resto do código (cascata de "unsafe assignment/argument" no
// linter da diretoria). Esses dois helpers passam pelo valor via `unknown`
// explicitamente, então nunca devolvem `any` em lugar nenhum.
export function readFrontmatterString(
  fm: Record<string, unknown> | undefined | null,
  key: string
): string | null {
  const v: unknown = fm?.[key];
  return typeof v === "string" ? v : null;
}

export function readFrontmatterNumber(
  fm: Record<string, unknown> | undefined | null,
  key: string,
  fallback: number
): number {
  const v: unknown = fm?.[key];
  return typeof v === "number" ? v : fallback;
}

export function readFrontmatterBoolean(fm: Record<string, unknown> | undefined | null, key: string): boolean {
  const v: unknown = fm?.[key];
  return v === true;
}

export interface ConvertedBook {
  title: string;
  author: string;
  markdown: string;
  pageCount: number;
  chapterCount: number;
}

// Dois tipos de block ref servem de alvo pro "retomar leitura": `pN` (uma
// por "página"/arquivo original) e `sN` (uma por parágrafo, bem mais fina).
// Compartilhado entre reading.ts (editor normal) e a estante de livros
// (Fase 6), que precisa do MESMO critério pra calcular % de progresso sem
// nenhum estado próprio — só lê o que já existe no metadataCache.
export const RESUME_BLOCK_RE = /^[ps]\d+$/;

export interface ReadingProgress {
  index: number;
  total: number;
  percent: number;
}

/** Calcula quanto do livro já foi lido a partir dos block refs resumíveis
 *  (`^pN`/`^sN`) e de onde `feather-last-pos` aponta — sem precisar abrir o
 *  livro, só os dados já guardados pelo Obsidian no metadataCache. */
export function computeReadingProgress(
  blocks: Record<string, { position: { start: { line: number } } }> | undefined,
  lastPos: unknown
): ReadingProgress | null {
  if (!blocks) return null;
  const ids = Object.keys(blocks).filter((id) => RESUME_BLOCK_RE.test(id));
  if (!ids.length) return null;
  // a ordem de inserção no Record não é garantida — ordena pela posição real no arquivo
  ids.sort((a, b) => blocks[a].position.start.line - blocks[b].position.start.line);
  const total = ids.length;
  if (typeof lastPos !== "string") return { index: 0, total, percent: 0 };
  const id = lastPos.replace(/^\^/, "");
  const idx = ids.indexOf(id);
  if (idx === -1) return { index: 0, total, percent: 0 };
  return { index: idx, total, percent: Math.round(((idx + 1) / total) * 100) };
}

export type GoalStatus = "ahead" | "onTrack" | "behind" | "done";

export interface GoalProgress {
  status: GoalStatus;
  expectedIndex: number; // quantos trechos já deveriam ter sido lidos até hoje, dividindo o período igualmente
  actualIndex: number; // quantos trechos já foram lidos de fato
  total: number;
  blocksPerDay: number; // ritmo médio constante do plano inteiro (total dividido pelos dias do período)
  daysRemaining: number;
  blocksRemaining: number;
}

/** Planejamento de leitura: uma data de início (`feather-plan-start`, gravada
 *  automaticamente na primeira vez que a meta é definida) e uma data-alvo
 *  (`feather-target-date`) dividem o livro em partes iguais por dia — nenhum
 *  histórico de leitura real é guardado, só essas duas datas mais o progresso
 *  que o resto do plugin já rastreia. Com isso dá pra comparar "quanto eu já
 *  deveria ter lido até hoje" (divisão linear do período) contra "quanto eu
 *  realmente li", e classificar em adiantado/em dia/atrasado/concluído. */
export function computeGoalProgress(
  total: number,
  currentIndex: number, // 0-based: índice do último block ref lido
  startDateISO: string,
  targetDateISO: string
): GoalProgress {
  const MS_PER_DAY = 86400000;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(`${startDateISO}T00:00:00`);
  const target = new Date(`${targetDateISO}T00:00:00`);

  const totalDays = Math.max(1, Math.round((target.getTime() - start.getTime()) / MS_PER_DAY));
  const elapsedDays = Math.min(totalDays, Math.max(0, Math.round((today.getTime() - start.getTime()) / MS_PER_DAY)));
  const blocksPerDay = total / totalDays;
  const expectedIndex = Math.round(blocksPerDay * elapsedDays);
  const actualIndex = currentIndex + 1;
  const daysRemaining = Math.max(0, totalDays - elapsedDays);
  const blocksRemaining = Math.max(0, total - actualIndex);

  let status: GoalStatus;
  if (actualIndex >= total) {
    status = "done";
  } else if (today.getTime() > target.getTime()) {
    status = "behind"; // prazo já vencido e ainda não terminou
  } else {
    // meio dia de ritmo serve de tolerância — evita rotular "atrasado"/"adiantado"
    // por uma diferença de poucos trechos que não significa nada na prática
    const tolerance = Math.max(1, Math.round(blocksPerDay * 0.5));
    const diff = actualIndex - expectedIndex;
    if (diff > tolerance) status = "ahead";
    else if (diff < -tolerance) status = "behind";
    else status = "onTrack";
  }

  return {
    status,
    expectedIndex,
    actualIndex,
    total,
    blocksPerDay: Math.round(blocksPerDay * 10) / 10,
    daysRemaining,
    blocksRemaining,
  };
}

export function escapeMdInline(s: string): string {
  // escapa só o essencial pra não quebrar a estrutura do markdown gerado
  return s.replace(/([*_`])/g, "\\$1");
}

export interface ReadingLogEntry {
  date: string; // YYYY-MM-DD
  index: number; // 0-based, mesmo índice de ReadingProgress
}

const READING_LOG_MAX_ENTRIES = 60; // ~2 meses de histórico diário — mais que suficiente pra calcular ritmo recente, sem inchar o frontmatter

/** Lê `feather-reading-log` do frontmatter: um array de strings
 *  "YYYY-MM-DD:índice" — texto puro, nada de JSON serializado, consistente
 *  com o resto do plugin. Qualquer item mal-formado é ignorado, não quebra
 *  a leitura do resto. */
export function parseReadingLog(raw: unknown): ReadingLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ReadingLogEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const m = /^(\d{4}-\d{2}-\d{2}):(\d+)$/.exec(item);
    if (!m) continue;
    out.push({ date: m[1], index: Number(m[2]) });
  }
  return out;
}

export function serializeReadingLog(entries: ReadingLogEntry[]): string[] {
  return entries.map((e) => `${e.date}:${e.index}`);
}

/** Acrescenta um ponto no histórico de ritmo real — no máximo um por dia
 *  (se já existe uma entrada de hoje, ela é substituída pelo índice mais
 *  recente, não duplicada) — pra não inchar o frontmatter a cada rolagem
 *  de página. Mantém só as últimas `READING_LOG_MAX_ENTRIES`. */
export function appendReadingLogEntry(existing: ReadingLogEntry[], todayISO: string, index: number): ReadingLogEntry[] {
  const next = existing.filter((e) => e.date !== todayISO);
  next.push({ date: todayISO, index });
  next.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return next.slice(-READING_LOG_MAX_ENTRIES);
}

export interface RecentPace {
  blocksPerDay: number;
  windowDays: number; // quantos dias o histórico disponível realmente cobre (pode ser menor que o pedido)
}

/** Ritmo real medido no histórico de leitura (não no plano/meta): compara o
 *  primeiro e o último ponto dentro da janela de `days` dias mais recentes.
 *  null se não houver histórico suficiente (menos de 2 pontos, ou um único
 *  dia registrado) pra calcular um ritmo de verdade. */
export function computeRecentPace(entries: ReadingLogEntry[], days = 7): RecentPace | null {
  if (entries.length < 2) return null;
  const sorted = [...entries].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const last = sorted[sorted.length - 1];
  const cutoff = new Date(`${last.date}T00:00:00`);
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffISO = cutoff.toISOString().slice(0, 10);
  const windowEntries = sorted.filter((e) => e.date >= cutoffISO);
  const first = windowEntries[0] ?? sorted[0];
  if (first.date === last.date) return null;
  const windowDays = Math.max(
    1,
    Math.round((new Date(`${last.date}T00:00:00`).getTime() - new Date(`${first.date}T00:00:00`).getTime()) / 86400000)
  );
  const blockSpan = last.index - first.index;
  return { blocksPerDay: Math.round((blockSpan / windowDays) * 10) / 10, windowDays };
}

export function yamlEscape(s: string): string {
  return s.replace(/"/g, '\\"');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // Reconstrói num ArrayBuffer de verdade (nunca um `as` assertion) — garante
  // o tipo sem depender de como cada versão do TypeScript infere `.buffer`
  // num typed array, que já causou inconsistência entre ambientes antes.
  const copy = bytes.slice();
  const buf = new ArrayBuffer(copy.byteLength);
  new Uint8Array(buf).set(copy);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  // Indexação explícita em vez de `Array.from(...).map(...)` — alguns
  // ambientes de lint/TS (sem `DOM.Iterable` no `lib`) não resolvem bem o
  // tipo de `Array.from()` sobre um typed array, vazando `any`/"unsafe".
  const digestBytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < digestBytes.length && i < 8; i++) {
    const h = digestBytes[i].toString(16);
    hex += h.length < 2 ? `0${h}` : h; // 8 bytes bastam pra identificar o arquivo, sem exagerar no tamanho
  }
  return hex;
}

export function buildFrontmatter(opts: {
  sourceName: string;
  format: string;
  bookId: string;
  title: string;
  author: string;
}): string {
  const now = new Date().toISOString().slice(0, 10);
  return [
    "---",
    "feather-book: true",
    `feather-source: "${yamlEscape(opts.sourceName)}"`,
    `feather-format: ${opts.format}`,
    `feather-id: "${opts.bookId}"`,
    `title: "${yamlEscape(opts.title)}"`,
    `author: "${yamlEscape(opts.author)}"`,
    `feather-converted: ${now}`,
    "feather-font-scale: 1.0",
    'feather-last-pos: "^p1"',
    "---",
  ].join("\n");
}

export function assembleMarkdown(opts: {
  frontmatter: string;
  title: string;
  tocMarkdown: string;
  body: string;
}): string {
  return [opts.frontmatter, "", `# ${opts.title}`, "", "## Índice", opts.tocMarkdown, "", opts.body, ""].join("\n");
}

/** Dá um block ref único (`^cN`) pra cada heading "## " real do corpo e
 *  monta o índice linkando pro block ref (`[[#^cN|Título]]`), não pro texto
 *  do título (`[[#Título]]`). Isso resolve dois problemas de uma vez:
 *  títulos de capítulo repetidos (ex: dois capítulos chamados "Epílogo")
 *  deixariam o link `[[#Título]]` ambíguo — o Obsidian só acha o primeiro;
 *  e títulos com caracteres especiais de markdown podem quebrar o parsing
 *  do wikilink. Block ref é sempre único e sempre resolve certo. */
export function buildTocFromHeadings(body: string): { body: string; tocMarkdown: string; chapterCount: number } {
  let counter = 0;
  const entries: string[] = [];
  const newBody = body.replace(/^## (.+)$/gm, (_match, title: string) => {
    counter++;
    const id = `c${counter}`;
    entries.push(`- [[#^${id}|${title}]]`);
    return `## ${title} ^${id}`;
  });
  const tocMarkdown = entries.length
    ? entries.join("\n")
    : "_Este livro não trouxe um índice estruturado no arquivo original._";
  return { body: newBody, tocMarkdown, chapterCount: counter };
}
