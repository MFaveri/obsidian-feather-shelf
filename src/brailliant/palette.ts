// Vendorizado do plugin irmão Brailliant (../obsidian-img2text/src/palette.ts)
// em 27/11/2026. Puro, sem dependências do Obsidian — por isso dá pra copiar
// direto sem criar um acoplamento de build entre os dois projetos. Qualquer
// melhoria feita lá que valha a pena trazer pra cá precisa ser copiada à mão.
//
// Codificação compacta de cor por célula (RGB565: 5 bits R, 6 bits G, 5 bits
// B = 65536 cores, 4 hex/célula) — grava a cor direto no bloco de texto, sem
// depender da imagem original continuar existindo no vault.

export function encodeRGB565(r: number, g: number, b: number): number {
  const r5 = (r >> 3) & 0x1f;
  const g6 = (g >> 2) & 0x3f;
  const b5 = (b >> 3) & 0x1f;
  return (r5 << 11) | (g6 << 5) | b5;
}

const HEX = "0123456789abcdef";

function byteToHex(b: number): string {
  return HEX[(b >> 4) & 0xf] + HEX[b & 0xf];
}

export function word16ToHex(w: number): string {
  return byteToHex((w >> 8) & 0xff) + byteToHex(w & 0xff);
}
