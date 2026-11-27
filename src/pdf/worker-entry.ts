// Entry point separado só pra empacotar o Web Worker do pdfjs-dist como um
// arquivo próprio (pdf.worker.js), carregado via GlobalWorkerOptions.workerSrc
// no main.ts. Não importar nada daqui no resto do plugin.
import "pdfjs-dist/legacy/build/pdf.worker.mjs";
