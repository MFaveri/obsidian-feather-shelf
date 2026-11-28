// Ponte opcional com o Calibre: se o usuário tiver o Calibre instalado,
// usamos o `ebook-convert` dele pra converter formatos que não vale a pena
// reimplementar (MOBI, AZW3, FB2, DOCX, ...) em EPUB — e daí reusamos o
// pipeline de EPUB já existente. Sem Calibre, o comando avisa claramente e
// não quebra nada (ver PLANO.md §3.1).
//
// Desktop-only: usa módulos nativos do Node (child_process/fs/os/path/util)
// via `import()` dinâmico dentro das funções, sempre guardado por
// `Platform.isDesktop` — nunca no topo do arquivo, para não quebrar o
// Obsidian Mobile.

import { Platform } from "obsidian";

const WINDOWS_CANDIDATES = [
  "C:\\Program Files\\Calibre2\\ebook-convert.exe",
  "C:\\Program Files (x86)\\Calibre2\\ebook-convert.exe",
];
const UNIX_CANDIDATES = [
  "/usr/bin/ebook-convert",
  "/usr/local/bin/ebook-convert",
  "/opt/homebrew/bin/ebook-convert",
  "/Applications/calibre.app/Contents/MacOS/ebook-convert",
];

async function loadExecFileAsync() {
  if (!Platform.isDesktop) throw new Error("Calibre só funciona no Obsidian desktop.");
  const cp = await import("child_process");
  const util = await import("util");
  return util.promisify(cp.execFile);
}

/** Procura o `ebook-convert` do Calibre: primeiro no PATH, depois nos
 *  locais de instalação padrão por sistema operacional. Retorna o caminho
 *  usável, ou null se não achar nada (usuário provavelmente não tem Calibre). */
export async function findCalibre(): Promise<string | null> {
  if (!Platform.isDesktop) return null;
  const execFileAsync = await loadExecFileAsync();

  const candidates = ["ebook-convert", ...(Platform.isWin ? WINDOWS_CANDIDATES : UNIX_CANDIDATES)];
  for (const bin of candidates) {
    try {
      await execFileAsync(bin, ["--version"], { timeout: 5000 });
      return bin;
    } catch {
      // candidato não existe/não é executável — tenta o próximo
    }
  }
  return null;
}

/** Converte qualquer arquivo que o Calibre entenda pra EPUB, via arquivo
 *  temporário (o `ebook-convert` só trabalha com caminhos de arquivo, não
 *  com bytes em memória). Limpa o temporário mesmo se a conversão falhar. */
export async function convertToEpubViaCalibre(calibreBin: string, inputPath: string): Promise<Uint8Array> {
  if (!Platform.isDesktop) throw new Error("Calibre só funciona no Obsidian desktop.");
  const execFileAsync = await loadExecFileAsync();
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");

  const outputPath = path.join(os.tmpdir(), `feathershelf-${Date.now()}-${Math.random().toString(36).slice(2)}.epub`);
  try {
    await execFileAsync(calibreBin, [inputPath, outputPath], {
      timeout: 180_000,
      maxBuffer: 1024 * 1024 * 10,
    });
    const buf = await fs.promises.readFile(outputPath);
    return new Uint8Array(buf);
  } finally {
    fs.promises.unlink(outputPath).catch(() => {
      // arquivo temporário não essencial — se não der pra apagar, segue o jogo
    });
  }
}
