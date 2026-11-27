import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { convertPdf } from "./convert";
(window as any).FeatherPdfTest = { convertPdf, pdfjsLib };
