// Parser de ZIP minimalista, sem nenhuma dependência externa.
// Usa a API nativa DecompressionStream('deflate-raw') (validada na Fase 0
// deste projeto: funciona dentro do Chromium/Electron que o Obsidian usa,
// e também no Node >=18, o que permite testar este módulo fora do Obsidian).
//
// Suporta o suficiente de ZIP pra abrir EPUBs reais: Central Directory,
// Local File Headers, métodos STORED (0) e DEFLATE (8). Não suporta ZIP64
// (arquivos >4GB ou >65535 entradas) — limitação documentada, irrelevante
// pra ebooks.

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function findEOCD(bytes: Uint8Array): number {
  // O comentário do EOCD pode ter até 65535 bytes; procuramos de trás pra frente.
  const maxBack = Math.min(bytes.length, 65557);
  const start = bytes.length - maxBack;
  for (let i = bytes.length - 22; i >= start; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      return i;
    }
  }
  throw new Error("Não encontrei o End Of Central Directory — arquivo não parece ser um ZIP/EPUB válido.");
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  // @ts-ignore DecompressionStream existe no lib.dom.d.ts moderno; o ts-ignore
  // cobre ambientes com @types/node antigos que ainda não o declaram globalmente.
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([compressed.slice().buffer as ArrayBuffer]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

export async function unzip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEOCD(bytes);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  const result = new Map<string, Uint8Array>();
  let offset = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    const sig = view.getUint32(offset, true);
    if (sig !== CENTRAL_SIG) {
      throw new Error(`Central directory corrompido na entrada ${i} (offset ${offset}).`);
    }
    const compressionMethod = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const fileNameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + fileNameLength);
    const name = new TextDecoder("utf-8").decode(nameBytes);

    // Vai até o Local File Header pra achar onde os dados comprimidos começam
    // de fato (não confiamos que os campos locais == campos centrais).
    const localSig = view.getUint32(localHeaderOffset, true);
    if (localSig !== LOCAL_SIG) {
      throw new Error(`Local file header inválido para "${name}" (offset ${localHeaderOffset}).`);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);

    let data: Uint8Array;
    if (compressionMethod === 0) {
      data = compressed;
    } else if (compressionMethod === 8) {
      data = await inflateRaw(compressed);
    } else {
      throw new Error(`Método de compressão ${compressionMethod} não suportado (arquivo "${name}").`);
    }

    if (!name.endsWith("/")) {
      // ignora entradas de diretório
      result.set(name, data);
    }

    offset += 46 + fileNameLength + extraLength + commentLength;
  }

  return result;
}
