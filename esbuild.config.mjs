import esbuild from "esbuild";
import process from "process";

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

// O pdf.worker precisa ser um arquivo separado e carregável via URL (Web
// Worker não pode viver dentro do bundle principal) — por isso o segundo
// entrypoint. Formato IIFE (não ESM) pra funcionar como "classic worker"
// sem precisar de `new Worker(url, {type:"module"})`.
const workerCtx = await esbuild.context({
  ...commonOpts,
  format: "iife",
  entryPoints: ["src/pdf/worker-entry.ts"],
  outfile: "pdf.worker.js",
});

// O pdfjs-dist (única dependência externa do projeto) é pesado (~400KB
// minificado). Em vez de deixar ele dentro do main.js — o que faria TODO
// usuário pagar esse custo de parse/execução a cada abertura do Obsidian,
// mesmo quem nunca converte PDF — ele vira seu próprio arquivo ESM,
// carregado via `import()` dinâmico só na hora em que o comando de PDF
// roda de verdade (ver main.ts: loadPdfEngine()).
const pdfEngineCtx = await esbuild.context({
  ...commonOpts,
  format: "esm",
  entryPoints: ["src/pdf/engine-entry.ts"],
  outfile: "pdf-engine.js",
});

if (watch) {
  await mainCtx.watch();
  await workerCtx.watch();
  await pdfEngineCtx.watch();
} else {
  await mainCtx.rebuild();
  await workerCtx.rebuild();
  await pdfEngineCtx.rebuild();
  process.exit(0);
}
