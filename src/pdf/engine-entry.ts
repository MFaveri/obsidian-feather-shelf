// Módulo carregado SOB DEMANDA (import() dinâmico), não no onload() do
// plugin — é isso que mantém o custo de inicialização do Feathershelf
// pequeno pra quem nunca usa a conversão de PDF. Ver main.ts: loadPdfEngine().
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { convertPdf } from "./convert";

export function configureWorker(workerSrc: string): void {
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;
}

export { convertPdf };
