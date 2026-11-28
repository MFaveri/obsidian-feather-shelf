import esbuild from "esbuild";
import process from "process";
import fs from "fs";

const banner = `/* Feathershelf — auto-generated, do not edit. https://github.com/MFaveri/obsidian-feathershelf */`;
const watch = process.argv.includes("--watch");
const commonOpts = {
  bundle: true,
  format: "cjs",
  target: "es2018",
  logLevel: "info",
  sourcemap: watch ? "inline" : false,
  treeShaking: true,
  minify: !watch,
};

// O instalador oficial do Community Plugins só baixa manifest.json/main.js/
// styles.css do release — QUALQUER outro arquivo (pdf-engine.js, pdf.worker.js)
// nunca chegaria no disco de quem instala por ali (achado real do review da
// diretoria, ver PLANO.md). Por isso o pdfjs-dist e o worker não existem
// como arquivos soltos: são buildados EM MEMÓRIA (write:false) e embutidos
// como texto base64 dentro do próprio main.js. Continuam carregando sob
// demanda — são só STRINGS inertes até loadPdfEngine() decodificar e criar
// um Blob URL, então o custo de boot pra quem nunca converte PDF continua
// zero (o que muda é só o tamanho do ARQUIVO main.js, não o que ele executa
// no load do plugin).
async function buildPdfAssets() {
  const workerResult = await esbuild.build({
    ...commonOpts,
    format: "iife",
    entryPoints: ["src/pdf/worker-entry.ts"],
    write: false,
  });
  const engineResult = await esbuild.build({
    ...commonOpts,
    format: "esm",
    entryPoints: ["src/pdf/engine-entry.ts"],
    write: false,
  });

  const workerB64 = Buffer.from(workerResult.outputFiles[0].text, "utf-8").toString("base64");
  const engineB64 = Buffer.from(engineResult.outputFiles[0].text, "utf-8").toString("base64");

  const generated = `// ARQUIVO GERADO automaticamente pelo build (esbuild.config.mjs) — não editar à mão.
// pdfjs-dist + o worker clássico embutidos como base64: nunca executam no
// boot do Obsidian (texto inerte até loadPdfEngine() decodificar e criar um
// Blob URL pra importar/usar como worker) — viajam dentro do próprio
// main.js, funcionando em qualquer forma de instalação (oficial, BRAT,
// manual). Rode \`npm run build\` de novo depois de editar qualquer coisa em
// src/pdf/engine-entry.ts, src/pdf/worker-entry.ts ou o que eles importam.
export const PDF_ENGINE_B64 = ${JSON.stringify(engineB64)};
export const PDF_WORKER_B64 = ${JSON.stringify(workerB64)};
`;
  fs.writeFileSync("src/pdf/embedded-assets.ts", generated, "utf-8");
}

await buildPdfAssets();

const mainCtx = await esbuild.context({
  ...commonOpts,
  banner: { js: banner },
  entryPoints: ["src/main.ts"],
  // child_process/fs/os/path/util: só usados dentro de require() lazy no
  // src/calibre/bridge.ts (nunca no topo de um arquivo) — ainda assim
  // precisam estar aqui pra o esbuild não tentar embutir esses módulos do
  // Node no bundle (o que falharia; eles são fornecidos pelo runtime).
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", "child_process", "fs", "os", "path", "util"],
  outfile: "main.js",
});

if (watch) {
  await mainCtx.watch();
  // Nota: no modo watch, mudar algo em src/pdf/engine-entry.ts ou
  // worker-entry.ts não regenera os assets embutidos automaticamente — rode
  // `npm run build` (sem --watch) de novo depois de editar esses dois.
} else {
  await mainCtx.rebuild();
  process.exit(0);
}
