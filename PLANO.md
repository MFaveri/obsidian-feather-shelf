# Plano — Feathershelf
Plugin Obsidian: conversor de EPUB/PDF/outros formatos de livro em Markdown puro, com leitura acompanhada.

Status: **Fases 0-4 implementadas e deployadas. Núcleo funcional completo. Fase 5 (leitura paginada) implementada, aguardando teste real na UI do Obsidian pelo usuário.**
Projeto irmão: `../obsidian-img2text` (Brailliant) — reaproveitado (núcleo de conversão vendorizado em `src/brailliant/`), não substituído.

**Decisões confirmadas (26/11/2026):**
- Nome: **Feathershelf** (id: `feathershelf`).
- Estado de leitura (posição/zoom): no **frontmatter do próprio arquivo** (portabilidade > diffs limpos no git).
- Seguir direto pra Fase 0 sem revisão adicional do plano.

---

## 0. Princípios norteadores

1. **Tudo vira texto.** O arquivo final é um `.md` comum, abre em qualquer editor de texto, grepa, versiona no git, sincroniza em qualquer lugar.
2. **Zero binário embutido.** Nenhuma imagem solta, nenhuma fonte, nenhum blob. Capa/ilustrações viram arte de texto via Brailliant (reaproveitado), ou são descartadas.
3. **Minimizar dependências de runtime.** Preferir recursos nativos do navegador/Electron (`DecompressionStream`, parsing manual de formatos simples) a bibliotecas npm. Só aceitar uma dependência externa onde reimplementá-la não compensa (caso do PDF — ver §3.3).
4. **Minimizar plugins instalados.** Features de leitura (índice, comentários, retomar posição) usam ao máximo recursos *nativos* do Obsidian (comentários `%% %%`, block refs `^id`, painel "Outline" nativo, snippets CSS) em vez de reinventar UI própria sempre que o nativo já resolve.
5. **Um arquivo por livro** é o padrão (não uma pasta com um arquivo por capítulo) — é isso que faz o resultado "muito leve e abrível em qualquer lugar" de verdade. Ver §4.4 para o caso de livros gigantes.
6. **Dependência pesada aceita ≠ dependência pesada no boot.** Quando uma dependência grande é inevitável (pdfjs-dist), ela nunca entra no `main.js` carregado toda vez que o Obsidian abre — vira um chunk próprio (`import()` dinâmico) carregado só quando a feature que precisa dela é usada de verdade. "Minimalismo" aqui significa minimizar o custo pago por quem *não* usa a feature pesada, não só o tamanho total em disco. Ver §3.3/Fase 3 pro caso real (pdf-engine.js).

---

## 1. Nome

"Feather Weight Bookshelf" é longo demais pro id/title do manifest e pra aparecer na paleta de comandos. Sugestões mais enxutas, na mesma linha de naming que o Brailliant (uma palavra, memorável):

| Nome | Nota |
|---|---|
| **Feathershelf** | minha recomendação — junta as duas ideias, cabe como id único |
| Featherbind | remete a encadernação |
| Plumalivro | pegada PT-BR, combina com um projeto seu pessoal |
| Featherlight | mais genérico, já meio usado por aí |

Vou seguir com **Feathershelf** (id: `feathershelf`) neste plano; troca de nome depois é só find-replace no manifest/package.json.

---

## 2. Relação com o Brailliant

O README do Brailliant já diz: *"This is step one of a larger idea: lossless-enough PDF/EPUB → Markdown conversion"*. Ou seja, o Brailliant **é a peça de imagem** desse projeto maior. Duas opções de integração:

- **(A) Dependência leve:** Feathershelf detecta se Brailliant está instalado/habilitado e, se estiver, chama a função de conversão dele (via API exposta, `app.plugins.plugins['brailliant']`) para converter a capa/ilustrações em arte de texto embutida. Se não estiver instalado, simplesmente descarta as imagens (ou deixa um placeholder `[imagem removida: capa.jpg]`).
- **(B) Código compartilhado:** extrair o conversor de imagem (`converter.ts`, `palette.ts`) do Brailliant para um pacote/arquivo compartilhado que os dois plugins importam no build (sem relação em runtime).

**Recomendo (A)** — mantém os dois plugins independentes (podem ser instalados/atualizados separado, cada um publicável sozinho na comunidade), e é literalmente o "depender do mínimo de plugins": quem já tem o Brailliant ganha capas em texto de graça; quem não tem, só não tem capas, sem quebrar nada.

---

## 3. Pipeline de conversão

### 3.1 Formatos — fases

| Fase | Formato | Estratégia |
|---|---|---|
| MVP | **EPUB** | Parsing próprio (é só um ZIP de XHTML) — ver 3.2 |
| MVP | **TXT/MD** | Passthrough quase direto, só normaliza frontmatter |
| Fase 2 | **PDF (com camada de texto)** | `pdfjs-dist` (única dependência externa do projeto) — ver 3.3 |
| Fase 3 | **MOBI / AZW3 / FB2 / DOCX** | Sem parser próprio: se o usuário tiver **Calibre** instalado, chamamos `ebook-convert origem.mobi tmp.epub` via `child_process` (Obsidian desktop permite Node) e reusamos o pipeline de EPUB. Sem Calibre → aviso claro, sem crash. |
| Fora de escopo (por ora) | **PDF escaneado (sem texto, só imagem)** | Exigiria OCR (ex: Tesseract.js, pesado, ~2-5MB de wasm). Documentar como limitação conhecida; eventualmente virar um "Featherized OCR" opcional, não no core. |
| Fora de escopo | **DRM** (livros comprados com proteção) | Não há contorno legal/técnico razoável; o plugin deve detectar e avisar, não tentar quebrar. |

### 3.2 EPUB sem dependências — como dá pra fazer

Um EPUB é um ZIP com:
- `META-INF/container.xml` → aponta pro arquivo `.opf`
- `content.opf` → manifesto (lista de arquivos) + spine (ordem de leitura) + metadata (título, autor)
- `toc.ncx` (EPUB2) ou `nav.xhtml` (EPUB3) → índice/capítulos
- arquivos `.xhtml`/`.html` → o conteúdo, em ordem definida pelo spine
- imagens, fontes, CSS → descartamos (ou mandamos pro Brailliant)

Para abrir o ZIP **sem bundlar uma lib de descompressão**: o Electron do Obsidian roda num Chromium moderno que já expõe `DecompressionStream('deflate-raw')` nativamente. O formato ZIP (local file headers + central directory) é um parsing binário simples — dá pra ler o cabeçalho na mão (DataView) e jogar os bytes comprimidos pro `DecompressionStream` nativo pra inflar. **Zero dependência de ZIP.**
Risco: `DecompressionStream('deflate-raw')` só existe em Chromium 103+; checar a versão mínima do Electron que o Obsidian atual usa (praticamente certo que está coberta, mas validar no Phase 1 antes de ir longe) e, se faltar, ter um fallback minúsculo de inflate puro-JS só como rede de segurança.

HTML → Markdown: em vez de trazer o Turndown (dependência de ~20kB), **escrever um conversor próprio enxuto** — o HTML de um EPUB é bem previsível (`p`, `h1`-`h6`, `em`, `strong`, `blockquote`, `ul`/`ol`/`li`, `a`, `img`, `hr`, às vezes `table`). Um percorredor de DOM recursivo de ~150-200 linhas cobre 95% dos livros reais e evita mais uma dependência — consistente com a filosofia do Brailliant (zero deps de runtime até hoje).

### 3.3 PDF — a única dependência aceita

PDF é zlib (`FlateDecode`) por dentro também — então a descompressão dá pra fazer nativo de novo. O problema é tudo o resto: tabela de xref, object streams, árvore de páginas, mapeamento de glyph→caractere via `ToUnicode` CMaps (sem isso o texto extraído vira lixo em PDFs com fontes customizadas), outline/bookmarks pro índice. Isso é reimplementar boa parte do `pdf.js` da Mozilla — não compensa.

**Decisão: bundlar `pdfjs-dist`** (só a parte de extração de texto, sem o viewer) via esbuild, como dependência de build (vira parte do `main.js` final — o usuário não instala nada extra, só o `main.js` fica mais pesado, o que é aceitável: é *tempo de build*, não mais um plugin pra manter). Usamos:
- `getTextContent()` por página → texto
- `getOutline()` → índice/bookmarks do PDF
- número de página do PDF = nosso marcador de página nativo

### 3.4 Formato do arquivo Markdown de saída

```markdown
---
feather-book: true
feather-source: "Dom Casmurro.epub"
feather-format: epub
feather-id: "a93f2c1e"      # hash do arquivo original, pra detectar reconversão
title: Dom Casmurro
author: Machado de Assis
feather-converted: 2026-11-26
feather-font-scale: 1.0
feather-last-pos: "^p142"    # atualizado automaticamente ao ler
---

# Dom Casmurro

## Índice
- [[#Capítulo 1 — Do título]]
- [[#Capítulo 2 — Do livro]]
...

## Capítulo 1 — Do título
###### p. 1
^p1
Texto do capítulo...

###### p. 2
^p2
Mais texto...
```

- Frontmatter `feather-*` guarda metadados e o **estado de leitura** (posição, zoom) — tudo dentro do próprio arquivo, então o "retomar leitura" **sobrevive a mover o vault pra outra máquina**, sem precisar do `data.json` do plugin. (Trade-off: toda vez que a posição muda, o arquivo é tocado — aceitável, é só texto, não quebra nada; pra quem usa git isso vai gerar diffs de leitura, documentar isso claramente e oferecer opção de guardar o estado no `data.json` do plugin em vez do frontmatter, pra quem não quiser esse ruído.)
- Cada "página" vira um heading pequeno (`######`) + um **block ID nativo do Obsidian** (`^p142`). Isso dá de graça: link direto (`[[Livro#^p142]]`), robustez a pequenas edições do texto ao redor, e compatibilidade com o "Outline" nativo do Obsidian se também usarmos headings de capítulo maiores (`##`).
- Capítulos usam `##`/`###` normais → aparecem automaticamente no painel nativo **Outline** do Obsidian (já embutido, não é plugin de comunidade) — resolve "mostrar índice" sem UI própria extra. O Feathershelf adiciona por cima um comando de busca rápida (fuzzy) pra quem quiser pular direto por título do capítulo sem abrir o painel.

### 3.5 Por que não uma pasta com 1 arquivo por capítulo?

Mais "correto" estruturalmente, mas vai contra o pedido explícito: "arquivo... muito leve... aberto em qualquer editor de texto" — isso pede **um** arquivo. Texto puro de um livro de 400 páginas fica em torno de 500KB–1,5MB; Obsidian/qualquer editor de texto lida numa boa com isso. Só considerar quebrar em capítulos como opção configurável para antologias/box-sets gigantescos (ex: >5MB), nunca como padrão.

---

## 4. Funcionalidades de leitura

### 4.1 Retomar de onde parou
- Ao converter, cada "página" original vira `######/^pN` (§3.4).
- Plugin escuta abertura de arquivo (`workspace.on('file-open')`): se o frontmatter tem `feather-book: true`, lê `feather-last-pos` e faz scroll até o bloco (`editor.scrollIntoView` em Live Preview / rolar o container em Reading View).
- Ao navegar (scroll parado por ~1s, ou troca de arquivo/fechamento), detecta qual `^pN` está mais visível no viewport e grava de volta no frontmatter (debounced, não a cada pixel de scroll).
- Comando manual "Marcar página atual como meu marcador" pra quem quiser fixar manualmente em vez de confiar no auto-scroll-detect.

### 4.2 Índice (TOC)
- Fonte da verdade: headings normais do markdown (capítulo) + pequenos headings de página.
- UI 1 (zero código extra): habilitar o painel nativo **Outline** do Obsidian pro usuário (instrução no README, não precisamos nem programar nada).
- UI 2 (comando próprio): "Feathershelf: ir para capítulo..." → modal fuzzy (reaproveita o padrão `FuzzySuggestModal` que o Brailliant já usa em `ImagePickerModal`) listando só os headings de capítulo (ignora os `######` de página, que seriam ruído demais na lista).

### 4.3 Fonte maior/menor
- Dois comandos: "Aumentar fonte do livro" / "Diminuir fonte do livro" (sem hotkey padrão pra não brigar com o zoom global do Obsidian em `Ctrl/Cmd +/-`; usuário define o atalho que quiser).
- Implementação: grava `feather-font-scale` no frontmatter do arquivo atual, aplica uma classe CSS (`feather-reading`) + variável `--feather-font-scale` no container da view ativa. Um snippet CSS pequeno (gerado pelo plugin, ou documentado no README pro usuário colar) faz `font-size: calc(var(--font-text-size) * var(--feather-font-scale))` dentro de `.feather-reading`.
- Escopo por arquivo (não global) — cada livro guarda seu próprio zoom preferido.

### 4.4 Comentários
- **Não inventar sistema de anotação novo.** Obsidian já tem comentários nativos `%% isto não aparece na leitura %%` — ocultos em Reading View/Live Preview renderizado, visíveis em modo fonte. É texto puro, sobrevive a qualquer editor.
- Comando "Inserir comentário aqui" só insere `%%  %%` na posição do cursor com o cursor entre os `%%`. Zero parsing, zero armazenamento próprio.
- Feature extra opcional (fase polimento): comando "Listar comentários deste livro" → escaneia o arquivo atual por `%%...%%`, mostra numa lista com link para pular até cada um (`^pN` mais próximo).

---

## 5. Minimalismo — resumo do que NÃO vamos construir

| Precisa de | Em vez de plugin/UI próprio, usar |
|---|---|
| Ver estrutura do livro | Painel **Outline** nativo do Obsidian |
| Anotar trechos | Sintaxe de comentário nativa `%% %%` |
| Linkar pra um ponto exato | **Block references** nativos (`^id`) |
| Pular pro último lido | Frontmatter do próprio arquivo (não um banco externo) |
| Estilo de leitura (espaçamento etc.) | **Snippet CSS** nativo do Obsidian (settings → Appearance → CSS snippets), não um painel de configuração cheio de sliders |
| Capa/ilustrações em texto | Reaproveita o **Brailliant** já existente, via integração opcional |

Resultado: o usuário instala **um** plugin (Feathershelf) + opcionalmente o Brailliant (que ele já tem) — nenhuma dependência de terceiros tipo Dataview/Templater pra essas features de leitura.

---

## 6. Roadmap faseado

**Fase 0 — Spike técnico ✅ CONCLUÍDA (26/11/2026)**
- Confirmado: Obsidian instalado aqui roda em **Chromium 150** (bem acima do mínimo ~103 exigido por `DecompressionStream('deflate-raw')`).
- Testado num Chromium real: comprimi um texto com `zlib.deflateRawSync` (Node) e descomprimi de volta via `DecompressionStream('deflate-raw')` no browser — texto idêntico ao original. **Zero dependência de ZIP confirmada como viável.**
- Testado `pdfjs-dist` (legacy build, Node) em dois PDFs reais:
  - `tracemonkey.pdf` (paper acadêmico, 14 páginas, sem bookmarks): extraiu texto de todas as 14 páginas (84.790 caracteres) corretamente; `getOutline()` retornou `null` de forma limpa (sem crash) — confirma que o tratamento de "livro sem índice embutido" precisa só checar null, não é caso de erro.
  - `a4-with-outline-5pages.pdf` (5 páginas, 5 bookmarks): `getOutline()` retornou os 5 capítulos com título + destino; `doc.getPageIndex(item.dest[0])` resolveu cada um pro número de página certo (Chapter 1→pág.1 ... Chapter 5→pág.5). **API de índice/outline validada ponta a ponta.**
- Conclusão: as duas apostas técnicas do plano (§3.2 e §3.3) são seguras. Pode seguir pra Fase 1 sem risco técnico desconhecido.
- Protótipo de EPUB real (ZIP→OPF→spine→markdown) ainda não feito — fica como primeira tarefa da Fase 1, já que o EPUB em si (estrutura OPF/NCX) é mais sobre parsing de XML/HTML do que sobre a parte binária (que já foi validada acima).

**Fase 1 — MVP EPUB → Markdown ✅ IMPLEMENTADA e deployada (26/11/2026)**
- Scaffold criado (`obsidian-feather-shelf/`, mesma estrutura do Brailliant: esbuild + TS puro, zero framework).
- `src/epub/zip.ts` — parser de ZIP próprio (Central Directory + Local File Header) usando `DecompressionStream('deflate-raw')` nativo. Zero dependência.
- `src/epub/opf.ts` — parsing de `container.xml` + `.opf` (metadata, manifest, spine) via `DOMParser`, tolerante a XML malformado, busca metadata por `localName` (robusto a variação de namespace `dc:`).
- `src/epub/toc.ts` — índice via `nav.xhtml` (EPUB3) ou `toc.ncx` (EPUB2).
- `src/epub/htmlToMd.ts` — conversor HTML→Markdown próprio (sem Turndown), com suporte a **âncoras de fragmento** (`id`/`name`) pra inserir o heading de capítulo certo no ponto exato — essencial pra EPUBs que empacotam vários capítulos por arquivo HTML (caso comum, ex: Project Gutenberg).
- `src/epub/convert.ts` — orquestra tudo, gera o `.md` final com frontmatter (`feather-book`, `feather-id` via SHA-256, posição de leitura), "## Índice" com links `[[#Capítulo]]`, headings de capítulo e marcadores de página `######`/`^pN`.
- `src/main.ts` — comando "Converter EPUB em livro leve" com file picker nativo (`<input type=file>`, funciona cross-platform), cria a nota no vault e abre.
- **Testado de ponta a ponta com um EPUB real** (Dom Casmurro, Machado de Assis, via Project Gutenberg/archive.org — 8 arquivos HTML, 154 capítulos reais no índice): título/autor extraídos certos, as 154 entradas do índice bateram 1:1 com headings `##` no corpo (depois de corrigir o bug de "capítulos agrupados por arquivo" descrito abaixo), acentuação/UTF-8 preservada, heading duplicado (título do capítulo aparecendo 2x — uma vez do índice, uma vez do HTML original) detectado e colapsado automaticamente.
- **Bug pego e corrigido durante o teste real:** a primeira versão só casava TOC↔capítulo por `href` (arquivo), ignorando o `#fragmento`. Em EPUBs que agrupam várias capítulos por arquivo (comum), isso fazia o índice listar 150 entradas mas o corpo só ter ~7 headings reais — um índice **quebrado na prática** (a maioria dos links `[[#Capítulo]]` não apontaria pra lugar nenhum). Corrigido com matching por fragmento (id/name de âncora), reconstruindo o heading certo na posição certa dentro do walker do HTML→Markdown.
- Deployado na pasta local do plugin (`<vault>/.obsidian/plugins/feathershelf/`) + registrado em `community-plugins.json`. **Falta**: você recarregar o Obsidian (`Ctrl+P` → "Reload app without saving") e testar o comando na UI real — eu validei o pipeline de conversão isoladamente num Chromium real, mas não tenho como dirigir a UI do Obsidian em si por aqui.

**Correções pós-teste do usuário (26/11/2026, livro real "Coyote America" de Dan Flores):**
- Descrição do manifest estava grande demais pra uma linha na janela de Settings do Obsidian → encurtada pra "Converte EPUB/PDF em notas Markdown leves, com leitura acompanhada." (também no `package.json`).
- **Bug real:** títulos de capítulo vinham colados sem espaço ("CHAPTER 1Old Man America") quando o índice do EPUB marca número e título em elementos filhos separados dentro do mesmo `<a>` sem espaço no HTML de origem. Corrigido em `toc.ts` (`extractSpacedText`): junta nó-a-nó com espaço em vez de usar `.textContent` direto.
- **Bug real:** o dedupe de heading duplicado (capítulo repetido entre índice e HTML nativo, ex: "Copyright") não disparava quando havia uma linha "fantasma" entre os dois headings — sobra de um `<br>` solto fora de parágrafo ou um `<p>&nbsp;</p>` espaçador do HTML original, que sobrevivia como uma linha com só espaço em branco. Corrigido em `convert.ts`: remove linhas só-espaço antes do dedupe.
- Reconvertido e regravado `Coyote America.md` no vault com o pipeline corrigido (19 páginas/arquivos do spine, 17 capítulos no índice, todos batendo com headings reais no corpo).

Limitações conhecidas desta fase (documentadas, não bloqueiam o MVP):
- Capítulos com título idêntico (ex: "Olhos de ressaca." aparece 2x no livro de teste) geram link `[[#Título]]` ambíguo — o Obsidian pula só pro primeiro. Correção possível numa fase de polimento (sufixar títulos duplicados).
- Imagens embutidas tornam-se só `*[imagem: alt]*` — a ponte com o Brailliant (§2) ainda não foi implementada.
- Parágrafos vazios (`&nbsp;` isolado, comum como espaçador visual no HTML de origem) às vezes sobrevivem como linhas em branco com um espaço — cosmético, não quebra nada.
- Fase 2 (resume automático, comando de índice rápido, fonte +/-, comando de comentário) ainda não implementada — é o próximo passo.

**Fase 2 — Leitura acompanhada ✅ IMPLEMENTADA e deployada (26/11/2026)**
Tudo em `src/reading.ts` (`ReadingTracker`), ligado no `onload()` do `main.ts`. Nenhuma UI nova fora do essencial — tudo construído em cima de recursos nativos do Obsidian:
- **Resume automático (§4.1):** no `file-open` de um livro (`feather-book: true`), restaura o scroll pro block ref salvo em `feather-last-pos` (lê via `metadataCache.getFileCache().blocks`, API nativa — não precisa escanear texto). Um listener de `scroll` no `document` (capture:true, debounced 800ms) detecta a linha visível via `editor.cm` (ponte não-documentada pro CodeMirror 6, `lineBlockAtHeight` + `doc.lineAt`, protegida por try/catch — se a API mudar num update do Obsidian, essa feature simplesmente para de atualizar a posição em vez de quebrar o plugin) e acha o `^pN` mais próximo que está antes dela, gravando no frontmatter via `processFrontMatter` (edição segura de YAML, sem regex manual).
- **Comando "Marcar página atual como meu marcador":** fallback manual, usa a linha do cursor em vez do scroll — útil pra Reading View (onde o scroll-tracking via CM6 não se aplica) ou quando o auto-detect falhar.
- **Comando "Ir para capítulo..." (§4.2):** modal fuzzy (mesmo padrão `FuzzySuggestModal` do `ImagePickerModal` do Brailliant) listando só os headings `##` (capítulos, não as páginas `######`) via `metadataCache.getFileCache().headings`. O índice completo continua disponível de graça pelo painel **Outline** nativo do Obsidian (zero código).
- **Fonte +/- (§4.3):** dois comandos, gravam `feather-font-scale` no frontmatter (clamp 0.6–2.5, passo 0.1) e aplicam `view.contentEl.style.fontSize = scale + "em"` — escala relativa ao tamanho de fonte que o usuário já configurou no Obsidian, por livro.
- **Inserir comentário (§4.4):** comando que envolve a seleção em `%%...%%` ou insere `%%  %%` com o cursor no meio — usa só a sintaxe de comentário nativa do Obsidian, zero sistema de anotação próprio.
- **Não testado na UI real do Obsidian** (sem janela aberta no momento para automação — evitei forçar abrir/focar o app sem pedido explícito). Testado apenas typecheck + build limpos. Pontos a verificar na prática: (1) resume realmente rola até a página certa ao reabrir; (2) detecção de scroll não é intrusiva/não trava com arquivos grandes; (3) `editor.cm` resolve na versão instalada do Obsidian (ponte não-documentada, maior risco desta fase).

**Correção pós-teste do usuário (26/11/2026): resume voltava só pro início do capítulo, não pro ponto exato.**
- **Causa raiz:** o marcador de "página" (`^pN`) era colocado só uma vez por arquivo original do EPUB — pra "Coyote America" isso é ~1 por capítulo. O resume achava corretamente o `^pN` mais próximo antes da linha salva, mas a granularidade era grosseira: só dava pra voltar pro início do capítulo, nunca pro parágrafo exato onde a leitura parou.
- **Correção:** `htmlToMd.ts` agora dá um block ref próprio (`^sN`) pra **cada parágrafo** do livro (contador global, não reseta por capítulo — `convert.ts` passa um contador compartilhado por todo o spine). `reading.ts` passou a procurar o bloco mais próximo entre `^pN` E `^sN` (`RESUME_BLOCK_RE = /^[ps]\d+$/`), então agora o resume aterrissa no parágrafo certo, não só no capítulo certo.
- Testado com Coyote America real: 1990 parágrafos, cada um com seu `^sN` único, formatado corretamente no final da linha (`texto do parágrafo. ^s123`).
- Regravado `Coyote America.md` no vault com a correção (a posição de leitura salva não pôde ser preservada no regravamento — resetou pra `^p1` — mas o mecanismo de detecção fina já está ativo daqui pra frente).

**Fase 3 — PDF ✅ IMPLEMENTADA e deployada (26/11/2026)**
- `src/pdf/convert.ts` — pipeline completo via `pdfjs-dist` (única dependência externa do projeto, conforme §3.3). Metadados via `getMetadata()`, índice via `getOutline()` + `getPageIndex()` (achatado recursivamente pra incluir sub-níveis), texto via `getTextContent()` por página.
- **Reconstrução de parágrafo:** heurística — agrupa itens de texto em linhas por `hasEOL`, depois junta linhas em parágrafos até encontrar pontuação de fim de frase (`.?!"'”’:)`); senão emenda com espaço (quebra de linha por word-wrap). Testado com um paper acadêmico de 2 colunas sem outline — saiu legível, só perde espaço ocasional entre itens de texto adjacentes sem espaço explícito no stream do PDF (limitação inerente de extração de PDF, não tem solução geral).
- **Página real do PDF = marcador real** (`######`/`^pN`), mais fino que o proxy do EPUB. Cada parágrafo também ganha seu `^sN` (mesmo mecanismo do EPUB) — resume funciona igual.
- Capítulos: heading `##` inserido no topo da página de destino de cada entrada do outline (menos preciso que o fragmento usado no EPUB, já que bookmark de PDF referencia página+coordenada, não um elemento HTML — aceito como limitação documentada).
- **Dois bugs reais achados testando num browser de verdade (não só no Node da Fase 0):**
  1. **pdfjs exige um Web Worker de verdade num browser** (no Node ele roda sem configurar nada; num browser real, lança `Error: No "GlobalWorkerOptions.workerSrc" specified` sem fallback silencioso). Corrigido com um segundo entrypoint de build (`src/pdf/worker-entry.ts` → `pdf.worker.js`, empacotado separado do `main.js` via `esbuild.config.mjs` com dois contextos) e `GlobalWorkerOptions.workerSrc` configurado no `onload()` via `this.app.vault.adapter.getResourcePath(this.manifest.dir + "/pdf.worker.js")`.
  2. **`getDocument({data: bytes})` transfere (detach) o `ArrayBuffer` original pro worker** — qualquer uso de `bytes` depois disso (ex: o hash SHA-256 pro `feather-id`) falha com "detached ArrayBuffer". Corrigido calculando o hash ANTES de chamar `getDocument`.
- **Custo de tamanho real medido** (trade-off aceito e documentado desde o plano original, §3.3): `main.js` subiu de ~16KB pra ~425KB (minificado), mais um `pdf.worker.js` de ~1,37MB — total ~1,8MB só pra suportar PDF. É peso de build local, não dependência de runtime/rede, mas é a parte do projeto mais distante do "zero dependência" do resto.
- Testado com 2 PDFs reais: um de 5 páginas com outline (bookmarks batendo 1:1 com capítulos) e um paper acadêmico de 14 páginas, 2 colunas, sem outline (texto extraído corretamente nas 14 páginas, parágrafos reconstruídos de forma legível).
- **Não testado na UI real do Obsidian** (mesma limitação das fases anteriores — sem janela aberta pra automação no momento).

**Correções pós-teste do usuário (26/11/2026): PDF real (slide/apresentação do PowerPoint).**
- Teste real: `2026.04.28 - Treinamento Executivo - Manual Layout.pdf` (25 páginas, apresentação do PowerPoint exportada em PDF — texto em português, sem outline).
- **Bug real #1 — título inútil:** PowerPoint grava "Apresentação do PowerPoint" como título padrão nos metadados quando ninguém define um de verdade; isso virava o título (e nome do arquivo) da nota convertida. Corrigido: `isPlaceholderTitle()` detecta títulos-padrão conhecidos (PowerPoint/Word em pt-BR e en) e cai pro nome do arquivo original (bem mais informativo) nesses casos.
- **Bug real #2 — parágrafos de slide viravam um bloco só:** a heurística original só quebrava parágrafo na pontuação de fim de frase — mas texto de slide (títulos, bullets) raramente termina em ponto, então 5-6 bullets distintos ficavam colados numa "frase" só gigante. Corrigido: `reconstructParagraphs()` agora combina a pontuação com a posição vertical de cada linha (via `item.transform[5]`) — um salto vertical grande entre linhas (>1.6x a altura da linha anterior) força quebra de parágrafo mesmo sem pontuação, capturando a separação real entre caixas de texto de um slide. Prosa contínua (testada de novo com o paper acadêmico da Fase 3, sem regressão) continua reconstruída do mesmo jeito.
- Nota do usuário (`2026.04.28 - Treinamento Executivo - Manual Layout.md`) regravada com a versão corrigida, preservando a posição de leitura que ele já tinha salvo (`^s52` — confirma que o resume estava salvando posição de verdade em PDF também) e renomeada pra bater com o título corrigido.

**Correção pós-feedback do usuário (26/11/2026): "o problema da robustez é tornar o projeto pesado demais".**
- Preocupação legítima e tecnicamente real: o `main.js` com pdfjs embutido (425KB) é carregado e **executado pelo Obsidian em TODO boot do app**, pra TODO usuário com o plugin habilitado — mesmo quem nunca converte um PDF. O `pdf.worker.js` já era preguiçoso (só nasce quando `getDocument()` é chamado), mas o lado principal do pdfjs não era.
- **Correção: `pdfjs-dist` saiu do `main.js` por completo.** Agora é seu próprio arquivo ESM (`pdf-engine.js`, gerado por um terceiro contexto de build no `esbuild.config.mjs`), carregado via `import()` dinâmico **só dentro do comando "Converter PDF"**, na primeira vez que ele roda (com cache em memória pra não reimportar depois). `main.ts` não importa `pdfjs-dist` em lugar nenhum do topo do arquivo mais.
- **Resultado medido:** `main.js` voltou a **17KB** (quase idêntico ao tamanho de antes do PDF existir). `pdf-engine.js` (409KB) e `pdf.worker.js` (1,37MB) continuam existindo em disco, mas só entram na memória do processo se e quando o usuário de fato usar o comando de PDF — validado com um teste real de `import()` dinâmico num browser (converteu certo, 5 páginas/5 capítulos, import levou 154ms só na primeira chamada).
- Princípio novo adicionado ao §0: **"dependência pesada aceita ≠ dependência pesada no boot"** — qualquer dependência grande futura (ex: Tesseract pra OCR, se um dia entrar) segue o mesmo padrão de lazy-load.

**Fase 4 — Outros formatos via Calibre opcional + polimento**
- Detecção de `ebook-convert` no PATH, MOBI/AZW3/FB2/DOCX → EPUB → pipeline existente.
- Lista de comentários, settings tab, README, changelog, preparar pra Community Plugins (mesmo caminho que o Brailliant já está seguindo).

**Fase 4 — implementado (26/11/2026): ponte com o Calibre.**
- Novo módulo `src/calibre/bridge.ts`: `findCalibre()` procura `ebook-convert` no PATH e em locais de instalação padrão por SO; `convertToEpubViaCalibre()` roda a conversão via arquivo temporário (o `ebook-convert` só aceita caminho de arquivo, não bytes em memória) e devolve os bytes do EPUB resultante, que entram no pipeline de EPUB normal (mesma qualidade de saída, sem código duplicado).
- Novo comando "Converter outro formato (MOBI/AZW3/FB2/DOCX) via Calibre", registrado **só em `Platform.isDesktopApp`** — nem aparece no Obsidian Mobile.
- **Decisão de robustez importante:** os `require("child_process")`/`require("fs")`/etc. ficam DENTRO do corpo das funções, nunca como `import` no topo do arquivo. Um import no topo executaria (e quebraria) no load do plugin em QUALQUER plataforma, incluindo mobile, mesmo pra quem nunca usa Calibre — mesmo princípio de "peso pago só por quem usa a feature" do §0.6, aplicado aqui a compatibilidade de plataforma em vez de tamanho de bundle. Confirmado no `main.js` minificado: o `require("child_process")` só aparece dentro de `async function tt(){...}` (findCalibre), nunca no escopo do módulo.
- Testado nesta máquina (sem Calibre instalado): `findCalibre()` esgota todos os candidatos e retorna `null` de forma limpa; o comando mostra um aviso claro de "Calibre não encontrado" com link pra instalar — não tentei instalar Calibre só pra testar o caminho feliz (não haveria arquivo MOBI/FB2 real disponível pra testar de qualquer forma); o caminho infeliz (sem Calibre) é o que a maioria dos usuários vai ver primeiro mesmo.
- Custo em `main.js`: +2,2KB (17KB → 19,7KB) — módulos Node nativos não pesam nada no bundle (ficam `external`, nunca embutidos).

**Fase 4 — implementado (26/11/2026): correção de títulos de capítulo duplicados.**
- **Bug real latente** (presente desde a Fase 1, só notado agora): quando um livro tem dois capítulos com o mesmo título (ex: "Olhos de ressaca." aparece 2x em Dom Casmurro), o índice gerava dois links `[[#Olhos de ressaca.]]` idênticos — o Obsidian resolve esse tipo de link sempre pro PRIMEIRO heading com aquele texto, então o segundo link do índice levava pro capítulo errado.
- **Correção:** nova função `buildTocFromHeadings()` em `src/shared.ts`, usada tanto por `epub/convert.ts` quanto por `pdf/convert.ts`. Em vez de montar o índice a partir de uma lista de títulos separada (que podia nem bater 1:1 com os headings reais do corpo), ela varre o corpo JÁ MONTADO, dá um block ref único (`^c1`, `^c2`, ...) pra cada heading `## ` que encontra, e constrói o índice linkando pro block ref com texto customizado (`[[#^c5|Olhos de ressaca.]]`) em vez de pro texto do título. Block ref é sempre único — zero ambiguidade possível, e o índice agora reflete exatamente os headings que existem no corpo (nunca mais pode "descolar" da realidade).
- Testado de novo com Dom Casmurro: os dois capítulos "Olhos de ressaca." (posições 36 e 127 no livro) saíram com `^c36` e `^c127` distintos, cada um aparecendo exatamente 2x no arquivo (o heading + o link do índice) — confirma que a ambiguidade foi eliminada. Regressão ok em Coyote America (17 capítulos, sem mudança) e nos 3 PDFs de teste (outline-test, tracemonkey, slide-deck — nenhuma mudança de contagem).

**Fase 4 — implementado (26/11/2026): comando "Listar comentários deste livro".**
- Último item que faltava da lista original de features de leitura. Comentários continuam sendo o `%% %%` nativo do Obsidian (zero armazenamento próprio) — o comando só varre o texto do editor aberto, acha cada `%%...%%`, descobre em qual capítulo ele caiu (pelo heading mais próximo acima) e mostra tudo num `FuzzySuggestModal` (mesmo padrão do "Ir para capítulo..."); escolher um item pula pra linha. Comentário vazio (placeholder recém-criado por "Inserir comentário aqui") não entra na lista.

**Fase 4 — implementado (27/11/2026): ponte com o Brailliant e documentação pública.**
- Núcleo puro do Brailliant (`converter.ts` + `palette.ts`, sem dependência do Obsidian — só Canvas/ImageBitmap do navegador) vendorizado em `src/brailliant/`, com `DEFAULT_CONVERT_OPTIONS.columns` ajustado de 220 (foto isolada) pra 80 (ilustração embutida no fluxo de texto de um livro — 220 colunas de braille por imagem brigaria com o princípio "muito leve").
- `htmlToMd.ts` ganhou modo opcional `collectImages`: `<img>` vira um marcador `%%FEATHER_IMG_N%%` em vez de ser descartado; `epub/convert.ts` resolve cada marcador depois, achando os bytes da imagem no próprio ZIP já descompactado (resolução de caminho relativo feita à mão, sem polyfill de URL) e gerando o mesmíssimo formato de bloco ` ```text-art ` que o Brailliant usa — se o usuário tiver o Brailliant instalado, o preview colorido dele funciona de graça nessas ilustrações; se não tiver, ainda é Braille Unicode legível como texto puro.
- **Desligado por padrão** (`convertImagesToTextArt: false`) — ligar é uma configuração, não um comportamento automático; quando ligado, tem teto de 25 imagens por livro e pula imagens com nome claramente decorativo (spacer/divider/rule/blank/pixel), pra não inflar a nota com lixo visual.
- Cada imagem é independente: uma falhar (formato não suportado, ex: SVG puro; bytes corrompidos) não derruba a conversão do livro inteiro, só perde a arte daquela ilustração específica.
- Testado com Coyote America (25 ilustrações reais, incluindo a arte de título) com a opção ligada: as 25 converteram, zero falhas, nota cresceu de 549KB pra 655KB — crescimento real mas controlado, ainda muitíssimo mais leve que o EPUB original. Regressão com a opção desligada (padrão): nota idêntica à de antes dessa fase, sem mudança nenhuma.
- `README.md` e `CHANGELOG.md` escritos (em inglês, consistente com o Brailliant), documentando features, formato do arquivo gerado, princípios de design e o histórico de bugs reais corrigidos — prontos pra uma eventual publicação no Community Plugins, sem pressa nenhuma de fazer isso agora.

**Correção pós-feedback do usuário (27/11/2026): "eu só não gostei do limite de 25 imagens. Por quê?"**
- Pergunta justa — o teto de 25 foi decisão unilateral minha, não pedida, pra "proteger" contra notas gigantes. Mas a conversão de imagem já é opt-in: quem liga já está escolhendo o trade-off de tamanho, não precisa de um teto escondido decidindo por ela.
- **Bug relacionado, achado ao investigar:** acima do teto, a imagem nem ficava com texto alternativo — virava string vazia, perdendo a referência à imagem por completo. Corrigido: acima do teto (quando configurado), sempre mantém `*[imagem: alt]*`.
- **Correção principal:** teto default mudou de 25 pra **0 (sem limite)**. Fica exposto como configuração opcional ("Máximo de ilustrações convertidas por livro") pra quem quiser proteger contra um livro com centenas de imagens (gibi, livro infantil), mas o padrão agora é converter tudo.
- **Descoberta real ao reconverter com o limite removido:** Coyote America na verdade tem **102 imagens**, não 25 — o teto antigo estava descartando 77 fotos reais do livro (provavelmente as pranchas numeradas) sem avisar nada. Reconvertido: 102/102 imagens convertidas, zero falhas, nota foi de 549KB pra 1,08MB sem o filtro. Grande, mas é escolha consciente do usuário agora, não limite arbitrário meu.

**Correções pós-feedback do usuário (27/11/2026): qualidade e seletividade da arte de texto.**
- **Largura (colunas):** usuário testou com 80 colunas (padrão anterior) e reportou "mal dá pra entender o que é". Confirmado com ele e subido o padrão pra **220** — o mesmo valor original do Brailliant, já comprovado em uso real pra reconhecer o conteúdo da imagem.
- **Imagens decorativas escapando do filtro:** o filtro por nome de arquivo (spacer/divider/rule/...) não pega tudo — muitos EPUBs usam nomes genéricos (`img045.jpg`) pra filetes/réguas decorativas. Adicionado `probeImageSize()` em `brailliant/converter.ts` (lê só as dimensões reais via `createImageBitmap`, sem desenhar nada) — `epub/convert.ts` agora também filtra por proporção extrema (>12:1, típico de régua fininha) e dimensão mínima (<12px, ícones microscópicos) ANTES de gastar o trabalho de converter. Essas imagens caem no texto alternativo normal, não em arte ilegível.
- **Peso real medido:** com 220 colunas + cor gravada (padrão do Brailliant), uma ÚNICA ilustração do Coyote America ocupou ~184KB — a parte de cor (RGB565, 4 chars/célula) é ~4x o tamanho do desenho em Braille puro. Com as 35 ilustrações reais do livro (as outras 67 foram corretamente filtradas pelo novo `probeImageSize`), a nota foi pra 4,26MB.
- Perguntei ao usuário em vez de decidir por conta própria (lição aprendida do teto de 25 imagens) — confirmado: **`bakeColors: false` por padrão** pras ilustrações de livro. Resultado: mesma ilustração cai pra ~37KB (5x menor), nota do Coyote America completa cai pra 1,29MB. Ainda reconhecível (Braille monocromático preserva a forma/composição, só perde a cor), e muito mais alinhado com "pena leve".

**Correção pós-feedback do usuário (27/11/2026): filtro decorativo virando divisor, não texto morto.**
- Usuário sugeriu: em vez de simplesmente descartar uma imagem decorativa (filete/régua), converter pra algo como `---`. Faz sentido — um filete decorativo normalmente marca quebra de seção/cena no livro, então tem uma FUNÇÃO visual real que vale preservar.
- Implementado: a classificação decorativa agora distingue dois casos. "Divisor" (régua/filete fininho, por nome de arquivo OU proporção extrema >12:1) vira um `---` nativo do Markdown — o Obsidian já renderiza isso como linha divisória, sem precisar converter nada em arte ilegível. "Espaçador" (pixel/ícone microscópico <12px, sem função visual nenhuma) continua desaparecendo por completo.
- Retestado com Coyote America: os mesmos 35 blocos de arte reais, zero tokens não resolvidos, zero placeholders de alt-text sobrando — nesse livro específico as 67 decorativas eram todas ícones pequenos (foram pro caminho "espaçador"), não filetes de régua, mas a lógica do divisor está pronta pra qualquer livro que tenha separadores de cena de verdade.

---

## Fase 5 — Leitura paginada (27/11/2026)

**Pedido do usuário:** "agora que nosso resume funciona bem, o que quero fazer é termos a visualização do arquivo como se estivéssemos lendo um livro. A página se adapta ao tamanho da tela e passamos para a próxima com um clique ou toque, não precisando rolar o arquivo."

### Técnica escolhida: CSS multi-column do próprio navegador

Em vez de reimplementar "quanto texto cabe numa página" na mão (medição de altura de texto, quebra de parágrafo, etc.), a página usa o motor de layout do navegador: um contêiner com `column-width: <largura exata da viewport>px` faz o Chromium quebrar o conteúdo em "colunas" do tamanho certo sozinho — cada coluna = uma página. Trocar de página é só mover o contêiner `translateX(-N * largura)`. Reflow (redimensionar janela, trocar fonte) é só recalcular `column-width` de novo; o navegador refaz a quebra automaticamente, sem nenhuma lógica customizada de medição de texto.

**Spike validado antes de construir** (mesma disciplina da Fase 0): `spike-pagination.html` com 40 parágrafos sintéticos e âncoras de teste em pontos conhecidos.
- Contêiner de 500px: 19 páginas, âncoras em posições crescentes consistentes (1, 4, 6, 8, 10, 13, 15, 17).
- Mesmo conteúdo, contêiner de 300px (simulando tela menor/fonte maior): 30 páginas, âncoras recalculadas corretamente, ainda crescentes (2, 6, 10, 13, 17, 21, 24, 28).
- Confirma: a técnica reflowa corretamente e o mapeamento de posição por `getBoundingClientRect()` funciona dentro do layout multi-column.

### Implementado

- `src/reader/pagination.ts` — motor puro (sem Obsidian): `injectAnchors()` troca cada block ref (`^pN`/`^sN`/`^cN`) por uma âncora HTML invisível **só na cópia em memória usada pra renderizar** (nunca toca o arquivo salvo — o arquivo continua puro texto, abrível em qualquer editor); `measurePages()` mede total de páginas e a página de cada âncora; `pageForBlockId()`/`blockIdForPage()` fazem a ponte nos dois sentidos com o sistema de resume já existente (mesmo campo `feather-last-pos` do frontmatter).
- `src/reader/BookView.ts` — um `ItemView` novo do Obsidian (`feathershelf-book-view`): renderiza o corpo do livro via `MarkdownRenderer.render()` (a própria API do Obsidian, sem reimplementar nada de parsing de markdown) dentro do contêiner paginado. Navegação: zonas de clique/toque nas bordas esquerda/direita (28% cada, convenção comum de leitor de e-book), setas do teclado (←/→), barra de espaço. `ResizeObserver` recalcula páginas automaticamente quando a janela muda de tamanho.
- Ações da própria aba (ícones nativos do Obsidian, sem toolbar customizada): "Ir para capítulo..." (reusa os block refs `^cN` dos headings), aumentar/diminuir fonte (mesmo campo `feather-font-scale` do modo normal — trocar fonte aqui também funciona se você depois abrir a nota no editor comum), "Abrir nota normalmente" (sai do modo paginado pra editar/comentar).
- Links do índice (`[[#^cN|Título]]`) são interceptados: em vez de abrir uma aba de editor normal (comportamento padrão do Obsidian pra links de bloco), pulam direto pra página certa dentro do próprio modo de leitura.
- Resume integrado: abre na página salva em `feather-last-pos`; salva a posição (debounce de 600ms) enquanto o usuário vira página, usando o block ref mais próximo do topo da página atual — mesmo mecanismo de sempre, só que mapeado por página em vez de linha/scroll.
- Comando novo: "Abrir em modo de leitura (paginado)".

### Testado

- **Lógica pura de paginação/âncoras**: validada com o spike (técnica CSS) e com a regex real de `injectAnchors()` rodada sobre o markdown de verdade do Coyote America (2026 block refs reais, zero perdidos, zero duplicados — os 17 "sobrando" eram só os próprios links do índice, que devem continuar intactos).
- **NÃO testado ainda**: a `BookView` de verdade dentro do Obsidian (abrir o comando, navegar por clique/toque/teclado, confirmar que a paginação visual fica boa, testar o resume ao reabrir). Essa parte é inerentemente interativa/visual — diferente das fases anteriores (parsing puro, testável em qualquer browser headless), isso precisa dos olhos e do dedo do usuário na UI real. Build deployado em `.obsidian/plugins/feathershelf/`; falta o teste prático.

### Correções pós-teste do usuário (27/11/2026)

Usuário testou na UI real e reportou: "as páginas estão cortadas e a renderização das imagens sofreu bastante [...] a primeira nota parece alinhada à esquerda corretamente, mas correndo o arquivo isso acaba ficando bagunçado."

**Causa raiz (uma só, duas consequências):** `column-width` foi declarado sem travar `column-count`. Por padrão do CSS multi-column, o navegador cabe QUANTAS colunas daquele tamanho couberem lado a lado na largura disponível — numa janela larga isso significa 2-3 "páginas" inteiras desenhadas simultaneamente lado a lado, com conteúdos diferentes e desencontrados (exatamente o print do usuário: 3 blocos de texto sem relação visível ao mesmo tempo). Isso também explica o alinhamento "bagunçado" ao avançar: cada "página" lógica minha (`translateX`) não correspondia mais a uma coluna visual real do navegador.

**Correção #1 — `column-count: 1` travado no CSS.** Faz o navegador desenhar exatamente uma coluna (= uma página) por vez, sempre, não importa a largura da janela. Validado com um spike isolado simulando a largura larga do print do usuário (1900px): `columnsVisibleSimultaneously: 1` confirmado, visualmente uma coluna só preenchendo o frame.

**Correção #2 — blocos largos (arte de texto) encolhidos automaticamente.** Arte Braille/ASCII é texto monoespaçado de até 220+ caracteres por linha dentro de um `<pre>`, que não encolhe sozinho — ficava cortado pelo `overflow: hidden` da página. Novo método `fitWideBlocksToPage()`: mede a largura real de cada `<pre>` depois de renderizado e, se exceder o espaço disponível, aplica um `font-size` proporcionalmente menor (nunca abaixo de 15% do tamanho original, pra nunca sumir de vez) — delibera "não perfeita, mas cabe", exatamente como o usuário pediu. Chamado a cada `repaginate()` (resize, troca de fonte), resetando o encolhimento anterior antes de medir de novo pra não acumular erro. Se o Brailliant estiver instalado (renderiza `<canvas>` em vez de texto puro), isso já era resolvido só com `max-width: 100%` no CSS — também adicionado.
- Validado com spike: bloco de 220 colunas de `#` dentro de um contêiner de 1900px encolhido corretamente pra caber exatamente (`preFitsInPage: true`).

**Correção pós-reteste do usuário (27/11/2026): "continua do mesmo jeito".**
- Duas causas reais, não uma só:
  1. **CSS preso entre reloads do plugin.** `injectStylesOnce()` só injetava a tag `<style>` se ela ainda não existisse no documento — mas um reload PARCIAL do plugin (disable/enable, sem reiniciar o Obsidian inteiro) deixa a tag antiga viva no DOM, então a correção nunca entrava em vigor de verdade, por mais builds que eu fizesse. Corrigido: renomeado pra `injectStyles()`, que agora sempre SOBRESCREVE o `textContent` da tag (existente ou nova), nunca assume que o que já está lá é a versão atual.
  2. **Timing com o Brailliant instalado.** O usuário tem o Brailliant instalado — os blocos `text-art` viram um `<canvas>` colorido, pintado de forma ASSÍNCRONA (`colorRenderer.ts`: lê a imagem original do vault, decodifica, só então desenha — depois que `MarkdownRenderer.render()` já tinha resolvido). Minha paginação media o layout ANTES desse canvas aparecer; quando ele chegava, o conteúdo reflowava por baixo dos meus cálculos, deixando a página com pedaços de duas "fotografias" de layout diferentes ao mesmo tempo (texto do índice cortado à esquerda + canvas solto bem à direita, com vão vazio no meio — exatamente o segundo print do usuário).
  3. **Correção:** novo `MutationObserver` observando qualquer mudança no conteúdo renderizado (`childList`/`subtree`/`attributes`), disparando o mesmo recálculo debounced do resize. Resolve de forma genérica — não depende de saber se é o Brailliant ou qualquer outro processador de bloco de terceiros, cobre qualquer conteúdo que mude de tamanho depois do render inicial.
- Validado com spike isolado: medição inicial deu 1 página; um elemento "assíncrono" simulando o canvas do Brailliant foi inserido 50ms depois; o `MutationObserver` detectou e recalculou pra 7 páginas sozinho, sem intervenção manual.

**Correção pós-reteste do usuário (27/11/2026): "está sobrando espaço no canto e quando passo a página, a porção dela que era visível fica cortada".**
- **Causa raiz (matemática, não mais timing):** `padding: 0 36px` estava declarado no PRÓPRIO contêiner que também tem `column-width`. Padding num contêiner multi-column reduz o espaço disponível pra TODAS as colunas somadas — não por coluna individual. Resultado: a coluna real desenhada pelo navegador ficava 72px mais estreita do que o valor usado pelo JS pra calcular o `translateX` de cada página. Esse desvio de 72px se ACUMULAVA a cada página virada (5 páginas = 360px de desvio) — exatamente "sobra espaço" (a página real é mais estreita que o salto) e "corta ao virar" (depois de várias páginas, o desvio já é grande o bastante pra misturar conteúdo de duas páginas na tela).
- **Correção:** padding tirado do contêiner de colunas; a margem visual (respiro lateral de 36px) agora vai nos FILHOS diretos (`.feather-book-flow > *`), que não afeta a largura do contêiner multi-column em si — `column-width` e o `pageWidth` usado no `translateX` voltam a ser exatamente o mesmo número, sempre.
- Validado matematicamente com spike: `scrollWidth` do fluxo agora é um múltiplo EXATO de `pageWidth` (resto = 0), confirmando zero desvio acumulado entre páginas.

**Correção pós-reteste do usuário (27/11/2026): "a imagem está ocupando a página anterior inteira e o zoom está na página seguinte".**
- O bloco de ilustração do Brailliant é dois elementos (o `<canvas>` e a barra de zoom, `.img2text-controls`, ambos dentro de `.img2text-container`) — sem nenhuma instrução contrária, o CSS multi-column pode cortar a quebra de página bem no meio desses dois, deixando a imagem numa página e o controle de zoom na seguinte.
- **Correção:** `break-inside: avoid` (+ `-webkit-column-break-inside: avoid` pra compatibilidade) em `.img2text-container` (cobre o caso com Brailliant) e em `pre` (cobre o fallback sem Brailliant, texto puro). O navegador agora empurra o bloco inteiro pra próxima página se ele não couber por completo na atual, em vez de particioná-lo.
- Validado com spike: bloco "atômico" de duas partes posicionado perto do fim de uma página — as duas partes sempre caem na mesma página (confirmado via medição de posição), nunca mais divididas.

**Correção pós-reteste do usuário (27/11/2026): "o zoom ainda está ficando na página seguinte da imagem".**
- O `break-inside: avoid` sozinho não resolve quando o bloco inteiro já não cabe na ALTURA da página — não importa onde a quebra aconteça, se a imagem sozinha é mais alta que uma página inteira, o controle de zoom (elemento seguinte) é empurrado pra página de baixo de qualquer jeito. Diagnóstico real: a arte de capa (cols=220, rows=167 — formato retrato) tem altura natural de 2338px (cellSize 14px × 167 linhas) — meu ajuste anterior só limitava a LARGURA (`max-width`), deixando a altura livre pra crescer o quanto precisasse.
- **Correção:** `fitWideBlocksToPage()` agora também redimensiona `<canvas>` explicitamente pelas DUAS dimensões (não só largura) — calcula `scale = min(1, larguraDisponível/larguraNatural, alturaDisponível/alturaNatural)` e aplica em `canvas.style.width`/`height` (sobrescrevendo o `width: X%` que o Brailliant aplica, já que inline style setado depois vence). Mesma filosofia "não perfeita, mas cabe" já usada pro texto puro.
- Validado matematicamente: a mesma imagem de 1760×2338px, numa página de 1900×800px, encolhe pra 572×760px — cabe inteira na altura disponível, com folga pra barra de zoom abaixo, sem precisar que `break-inside` faça nada de especial.

### Implementado (27/11/2026): comando no menu de contexto

Pedido do usuário: "quero ter o comando de abrir no modo livro já no menu de contexto". Adicionado em dois lugares, não só um — qualquer um deles mostra o item só quando o arquivo é de fato um livro Feathershelf (`isFeatherBook`):
- **Explorador de arquivos** (botão direito numa nota): evento `file-menu`.
- **Dentro do editor** (botão direito com o livro já aberto): evento `editor-menu`.

Ambos reusam o mesmo `openBookView()` do comando da paleta — nenhuma lógica duplicada.

---

## Fase 6 — Estante de livros (planejada, não iniciada)

Pedido do usuário: "já coloca no seu roadmap aí que acho que vamos fazer uma página pra visualizar os livros, que mostre o quanto a pessoa já leu de cada um também... assim o plugin serve pra um acompanhamento de todo o hábito de leitura do usuário."

**Ideia:** uma view nova (painel/aba, não um arquivo) que varre o vault procurando notas com `feather-book: true` no frontmatter e mostra uma estante: capa minimalista (ou só título/autor — "zero binário" continua valendo aqui), e uma **barra de progresso de leitura** calculada a partir de `feather-last-pos` comparado contra o total de blocos `^sN`/`^pN` do livro (mesma lógica de `pageForBlockId`/`blockIdForPage` que a Fase 5 já tem, mas sem precisar abrir o livro — dá pra ler isso direto do `metadataCache` sem nem precisar da `BookView` paginada aberta).

**Esboço de escopo (a refinar quando chegar a vez):**
- Comando "Abrir estante de livros" → nova `ItemView` (ex: `feathershelf-library-view`) numa aba própria.
- Lista: todo arquivo com `feather-book: true`, ordenável por "lido recentemente" / "% concluído" / título.
- Progresso: `% = índice do bloco em feather-last-pos / total de blocos resumíveis no arquivo` — não precisa da `BookView` aberta, só ler `metadataCache.getFileCache(file).blocks` e contar quantos batem o padrão `^[ps]\d+$` antes/depois do bloco salvo.
- Clicar num livro da estante abre direto na `BookView` (Fase 5), na posição salva.
- Reaproveita 100% a infraestrutura já existente (frontmatter, block refs, `isFeatherBook`) — nenhuma mudança no formato do arquivo gerado pelas fases anteriores.

### Correção (27/11/2026): BookView não sobrevivia a reiniciar o Obsidian

Usuário reportou: "quando fecho o Obsidian e abro de novo, a nota que estava no modo livro tem um problema e não carrega, acabo tendo que fechar e abrir de novo."

**Causa raiz:** `BookView` nunca implementava `getState()`/`setState()` — a API do Obsidian pra persistir e restaurar o estado de uma view customizada entre sessões (fica salvo no `workspace.json` do vault). Sem isso, ao reiniciar o Obsidian e tentar recriar a aba que estava aberta, ele instanciava uma `BookView` vazia, sem saber qual arquivo deveria carregar — daí o "problema, não carrega".

**Correção:**
- `getState()`: devolve `{ filePath: this.file?.path }`.
- `setState()`: lê `filePath` do estado recebido e chama `setFile()` pra carregar o livro certo.
- Como não dá pra garantir se `onOpen()` ou `setState()` roda primeiro durante a restauração do workspace (comportamento interno do Obsidian, não documentado com certeza absoluta), o carregamento fica guardado em `pendingFilePath` e só efetivamente acontece quando o DOM da view (`flowEl`) já existe — chamado nos dois pontos (`onOpen` e `setState`), seguro não importa a ordem real.
- `main.ts` simplificado: `openBookView()` agora passa o `filePath` direto no `state` do `setViewState()`, deixando o próprio `setState()` cuidar do carregamento — mesmo caminho usado tanto pra abrir um livro novo quanto pra restaurar um depois de reiniciar o app, sem lógica duplicada.
- **Não testável fora do Obsidian real** (é especificamente sobre o ciclo de vida de restauração do workspace ao reiniciar o app) — usuário precisa confirmar fechando e abrindo o Obsidian de verdade com um livro em modo de leitura aberto.

**Diagnóstico pós-reteste do usuário (27/11/2026): "ainda não está carregando".**
- Inspecionei o `workspace.json` real do vault do usuário pra confirmar: `"state": {"filePath": null}`. Isso na verdade PROVA que a correção estava funcionando (o `getState()` rodou e gravou fielmente o que realmente existia) — só que a aba específica que o usuário testou já estava "contaminada" desde o primeiro teste quebrado (antes de qualquer correção), e vinha carregando esse vazio adiante a cada ciclo de salvar/restaurar, porque nenhum arquivo de verdade tinha sido carregado NAQUELA instância específica da aba.
- Pedido ao usuário: fechar essa aba específica e abrir um livro do zero (cria uma aba nova, com estado limpo) antes de testar de novo.
- **Robustez adicionada de qualquer forma:** tela em branco sem nenhuma explicação era, por si só, uma experiência ruim — adicionada uma mensagem clara ("Nenhum livro carregado nesta aba... feche e abra pelo comando") sempre que a view abrir sem conseguir associar um arquivo, seja por estado antigo/vazio ou por o arquivo original ter sido movido/apagado (nesse caso também dispara um aviso dizendo qual caminho não foi mais encontrado).
- **Confirmado pelo usuário (27/11/2026): os dois bloqueios da Fase 5 (zoom + restauração ao reiniciar) estão validados.**

### Implementado (27/11/2026): Fase 6 construída

- **`src/library/LibraryView.ts`** (novo): `ItemView` própria (`feathershelf-library-view`). `collectBooks()` varre `vault.getMarkdownFiles()`, filtra por `feather-book: true`; pra cada um lê `title`/`author`/`feather-converted` do frontmatter e chama `computeReadingProgress()`. `sortBooks()` com 3 modos: "lido recentemente" (padrão — por `feather-last-read`, livros nunca lidos caem pro fim ordenados por data de conversão), "% concluído", "título (A-Z)". Cada linha é clicável e abre o livro via `openBookView()`, com barra de progresso visual + percentual (ou "não iniciado" se nunca foi lido).
- **`src/shared.ts`**: `RESUME_BLOCK_RE` promovido de constante local (vivia só em `reading.ts`) pra compartilhada; nova `computeReadingProgress(blocks, lastPos)` pura (sem dependência do Obsidian) — calcula índice/total/percentual a partir dos block refs `^pN`/`^sN` já existentes, sem precisar abrir o livro nem duplicar nenhum estado novo.
- **Rastreamento de "lido recentemente" (necessário pro novo sort):** `feather-last-read` (timestamp ISO) agora é gravado toda vez que a posição de leitura muda — tanto no editor normal (`reading.ts::saveCurrentPosition`) quanto no modo paginado (`BookView.ts::savePosition`) — no mesmo `processFrontMatter()` que já grava `feather-last-pos`, sem escrita extra.
- **`src/reader/BookView.ts`**: `openBookView(app, file)` promovida de método privado do plugin pra função exportada — reusada pelo comando/menu de contexto E pela estante, uma única implementação.
- **`src/main.ts`**: `registerView(LIBRARY_VIEW_TYPE, ...)`, comando "Abrir estante de livros" (reusa a aba se já estiver aberta via `getLeavesOfType`+`revealLeaf`, não abre duplicada), ícone na barra lateral (ribbon) pra acesso rápido.
- Validado matematicamente com o arquivo real `Coyote America.md` (2009 blocos resumíveis no vault do usuário, `feather-last-pos` em `^s540`): cálculo bate com os 27% esperados (testado até o meio do livro).

### Implementado (27/11/2026): cards em grade + planejamento de leitura

Pedido do usuário: trocar a lista por "pequenos cards... quadriculado... como uma matriz", e um jeito de planejar a leitura.

- **Layout em grade:** `.feather-library-grid` (CSS Grid, `repeat(auto-fill, minmax(170px, 1fr))`) substitui as linhas da lista — cada livro é um `.feather-library-card` independente (título, autor, barra de progresso, %), que se reorganiza sozinho conforme a largura da janela.
- **Planejamento de leitura (v1, deliberadamente simples):** uma única data-meta por livro, guardada em `feather-target-date` no frontmatter — nenhum histórico, nenhum estado novo, mesma filosofia do resto do projeto. Botão "Definir meta"/"Editar meta" no card abre um modal simples (`TargetDateModal`) com um `<input type="date">`.
- **`computePacePlan(total, currentIndex, targetDateISO)`** em `shared.ts` (pura, sem dependência do Obsidian): recalculado a cada vez que a estante renderiza, comparando o progresso já salvo contra os dias que faltam até a meta. Devolve: dias restantes, trechos restantes, trechos/dia necessários pra cumprir o prazo, e dois estados especiais — `finished` (já terminou) e `overdue` (prazo passou sem terminar).
- O card mostra um de três textos conforme o estado: "Meta: DD/MM — faltam N trechos em Xd (Y/dia)" (no ritmo), "Atrasado — meta era DD/MM" (vermelho), ou "Concluído antes da meta 🎉" (verde).
- Validado matematicamente com os 3 cenários (no prazo, atrasado, concluído) usando os números reais do Coyote America (2009 blocos, índice 550) — os três batem com o esperado.
- **Fica pra uma v2, se fizer sentido:** acompanhamento de ritmo histórico (não só "o que falta", mas "como você está lendo de verdade nos últimos dias") exigiria guardar mais de um ponto no tempo, o que é um estado novo de verdade — propositalmente deixado de fora da v1 pra não inchar o escopo.

### Implementado (27/11/2026): alternador cards/lista + correção de alinhamento

Pedido do usuário: "gostei da visão dos cards... mas deixa opcional, pra quem preferir lista" + "os botões de meta estão em altura variadas, ajuste isso".

- **Alternador de visualização:** novo seletor no cabeçalho da estante (Cards / Lista), guardado em `settings.libraryLayoutMode` — persiste entre sessões, igual qualquer outra configuração do plugin. `LibraryView` recebe o plugin inteiro no construtor via uma interface mínima (`LibrarySettingsHost` — só `{settings, saveSettings()}`) pra não criar import circular entre `main.ts` e a view.
- No modo lista, os mesmos cards viram uma linha horizontal (`flex-direction: row`): título cresce pra preencher o espaço, autor e bloco de progresso (barra+%+meta, agrupados numa coluna só) ficam com largura fixa à direita — mais compacto que a grade.
- **Causa raiz do alinhamento variável:** o botão de meta vinha logo depois de um bloco de texto de altura VARIÁVEL (alguns cards têm meta/plano, outros não; alguns têm autor, outros não) — como cada card tem sua própria pilha vertical, o botão ficava na posição Y que sobrasse depois desse texto, diferente em cada card.
- **Correção:** `margin-top: auto` no botão — como o card já é `display:flex; flex-direction:column`, isso empurra o botão pro fim do espaço disponível sempre, em vez de ficar logo depois do texto. Como os cards de uma mesma linha do grid já têm a MESMA altura (comportamento padrão do CSS Grid — todos esticam pra igualar o maior da linha), o resultado é todo botão sempre na mesma altura, não importa quanto texto o card tem acima.
- Validado com spike: 3 cards com quantidades de texto bem diferentes acima do botão — os três botões terminam exatamente na mesma posição Y (confirmado via medição de `getBoundingClientRect`).

### Ajuste (27/11/2026): barra de progresso também alinhada, não só o botão

Pedido do usuário: "quero que vc deixe as barras de progresso alinhadas tb... alinhe tudo para baixo, logo acima do botão de meta."

- O `margin-top: auto` passou do botão sozinho pro bloco inteiro `.feather-library-progress-col` (que agrupa barra+%+meta num único container flex-column, `gap: 2px`). O botão ganhou um `margin-top: 6px` fixo e simples, sempre logo depois desse bloco.
- Resultado: barra, percentual e (quando existe) a linha de meta formam um grupo único que gruda no fim do card, com o botão colado logo abaixo — não um espalhado em alturas diferentes.
- Validado com spike reproduzindo os 3 cenários do pedido anterior (cards com quantidades de texto diferentes acima, incluindo um com e outros sem a linha de meta): o bloco de progresso termina exatamente na mesma posição Y nos três cards (113px), com o mesmo espaço fixo até o botão (12px) — confirmado via medição de `getBoundingClientRect`.

### Correção + feature (27/11/2026): meta "não fazia nada" + status em dia/atrasado/adiantado/concluído

Pedido do usuário: "defini a meta de um, mas isso não fez nada. Precisamos de algum mostrador... as metas poderiam dividir o período em quantidades de páginas iguais e, através do acompanhamento, saber se a leitura está em dia, atrasada, adiantada ou concluída."

**Bug real encontrado:** `saveTargetDate()` chamava `this.render()` logo depois de `processFrontMatter()` resolver — mas a escrita do frontmatter pelo Obsidian é assíncrona em relação ao `metadataCache` (o cache nem sempre termina de reprocessar o arquivo a tempo do `render()` seguinte já rodar), então a releitura às vezes pegava o frontmatter ANTIGO, sem a meta recém-salva — exatamente o "não fez nada" relatado.

**Correção:** a `LibraryView` agora guarda os livros numa lista em memória (`this.books`), preenchida uma vez (`refresh()`, chamado só ao abrir a view ou no botão "⟳" de atualizar manual). `saveTargetDate()` não depende mais de reler o vault — atualiza o objeto em memória direto (`book.targetDate`/`book.planStart`) e re-renderiza a partir dali, sem nenhuma corrida contra o `metadataCache`.

**Status de leitura (adiantado/em dia/atrasado/concluído):**
- Nova função pura `computeGoalProgress(total, currentIndex, startDateISO, targetDateISO)` em `shared.ts`, substituindo a `computePacePlan` anterior (que só olhava "quanto falta / quantos dias restam", sem noção de ritmo esperado).
- Precisa de DUAS datas, não uma: `feather-target-date` (já existia) e a nova `feather-plan-start` — gravada automaticamente na PRIMEIRA vez que a meta é definida (fica fixa depois disso, a não ser que a meta seja removida e definida de novo). É essa dupla de datas que permite "dividir o período em partes iguais": `blocksPerDay = total / diasDoPlanoInteiro`, e daí `esperadoAtéHoje = blocksPerDay × diasJáPassados`.
- Comparando o esperado contra o real (com meio dia de ritmo como tolerância, pra não rotular "atrasado" por uma diferença de 2-3 trechos que não significa nada): **adiantado** (bem à frente do esperado), **em dia** (dentro da tolerância), **atrasado** (bem atrás do esperado OU prazo já vencido sem terminar), **concluído** (já leu tudo).
- Mostrador: uma pílula colorida no card (cinza "Em dia", verde "Adiantado", vermelho "Atrasado", roxo/accent "Concluído 🎉"), com tooltip mostrando os números exatos (esperado X/total, real Y/total, ritmo Z/dia).
- Validado matematicamente com 5 cenários (em dia exato, adiantado, atrasado, concluído, prazo vencido sem terminar) usando um plano de 2000 trechos / 20 dias (100/dia) — os 5 batem com o esperado.
- **Migração do livro que o usuário já tinha definido meta antes desta correção:** esse registro só tem `feather-target-date` (gravado pela versão antiga), sem o `feather-plan-start` novo — o mostrador de status só aparece pra ele depois que o usuário reabrir "Editar meta" e salvar de novo (mesmo sem mudar a data), o que grava a data de início que faltava. Metas novas, daqui pra frente, já vêm completas.

### Validado (27/11/2026): Calibre de verdade, ponta a ponta

Pendência antiga da lista de "falta fazer" — Calibre nunca tinha sido testado de verdade (não estava instalado na máquina de dev).

- Instalado via `winget install calibre.calibre` (9.19.0).
- `findCalibre()` encontrou o binário exatamente no caminho de fallback já previsto no código (`C:\Program Files\Calibre2\ebook-convert.exe`) — confirma que o código de detecção estava certo mesmo sem nunca ter sido exercitado contra uma instalação real.
- Testada a ponte completa fora do Obsidian (Node puro, sem precisar abrir o app): `ebook-convert` converteu um `.txt` de teste em EPUB real (26KB) — confirma `execFile`+timeout+leitura do arquivo temporário funcionando de verdade, não só em teoria.
- Testado também o pipeline inteiro — Calibre gera o EPUB, e esse EPUB real passa pelo `convertEpub()` do próprio plugin (parser de EPUB já existente, sem nenhuma mudança): saiu markdown correto, com frontmatter, índice e capítulo detectado (`Capítulo 1 ^s1`). Isso precisou de um polyfill de `DOMParser`/`Node` (via `linkedom`, instalado com `--no-save` só pra esse teste e removido depois) — confirma que o parser depende mesmo do DOM do Electron, não funciona em Node puro sem polyfill, consistente com ser desktop-only por design.
- Nenhum bug encontrado — a ponte com o Calibre funciona como projetada.

### Implementado (27/11/2026): histórico de ritmo real de leitura (v2 que tinha ficado anotada)

Essa era a ideia deixada de propósito fora da v1 do planejamento: não só "quanto falta pra meta", mas "como você andou lendo de verdade nos últimos dias".

- Novo campo de frontmatter `feather-reading-log`: array de texto puro no formato `"YYYY-MM-DD:índice"` (ex: `["2026-11-20:120", "2026-11-25:540"]`) — nada de JSON serializado nem estado em outro lugar, mesma filosofia "tudo vira texto" do resto do projeto.
- Gravado automaticamente nos dois pontos onde a posição de leitura já era salva (`reading.ts` no modo editor normal, `BookView.ts` no modo paginado) — reusa o MESMO índice que a estante já calculava pra %, nenhum cálculo novo. No máximo uma entrada por dia (uma nova leitura no mesmo dia substitui a entrada de hoje, não duplica) — evita inchar o frontmatter a cada rolagem de página. Mantém só as últimas 60 entradas (~2 meses).
- `computeRecentPace(entries, days=7)` em `shared.ts`: olha o primeiro e o último ponto dentro da janela de dias pedida e calcula trechos/dia de verdade. Retorna `null` quando não há histórico suficiente (menos de 2 pontos, ou só um dia registrado) — nesse caso a estante simplesmente não mostra a linha de ritmo, sem erro nem placeholder estranho.
- Mostrado no card como `Ritmo real: X/dia`, junto da linha de meta — complementa (não substitui) o status adiantado/em dia/atrasado/concluído, que continua sendo sobre o PLANO (linear, meta vs. hoje); o ritmo real é sobre o HÁBITO (como você tem lido de fato).
- Validado com simulação de 10 dias de leitura com ritmo variável (~15-17 trechos/dia): `computeRecentPace` devolveu 15.9/dia pros últimos 7 dias, consistente com a média real simulada; confirmado que salvar duas vezes no mesmo dia não duplica entrada; confirmado que com só 1 ponto no histórico a função devolve `null` sem quebrar.
- Livros convertidos antes dessa mudança não têm histórico ainda — a linha de ritmo real só aparece depois de pelo menos 2 dias de leitura registrados a partir de agora. Não precisa de nenhuma migração (campo ausente é só `undefined`, tratado como array vazio).

### Publicado (27/11/2026): repositório + primeiro release (sem abrir PR pra Obsidian ainda)

Pedido do usuário: fazer tudo da lista exceto deixar a submissão oficial pro Community Plugins por último — preparar repo/release agora, não abrir o PR ainda.

- README.md e CHANGELOG.md atualizados pra refletir as Fases 5 e 6 (modo paginado, estante, metas, status, ritmo real), que não estavam documentadas.
- **Achado antes de publicar:** o primeiro `git add -A` ia commitar `test-fixtures/` com 2 EPUBs de livros reais com direito autoral (Coyote America, Dom Casmurro), além de vários HTMLs/bundles de spike avulsos na raiz (sobra de testes manuais de fases anteriores) — nada disso devia ir pra um repositório público. Removido tudo antes do commit real, confirmado por `git status` que nenhum `.epub`/`.pdf` entrou no commit final.
- Repositório criado: https://github.com/MFaveri/obsidian-feather-shelf (público, via `gh repo create --push`).
- Release `0.1.0` publicado com os 4 artefatos que o Community Plugins exige: `manifest.json`, `main.js`, `pdf.worker.js`, `pdf-engine.js` — confirmado via `gh release view --json assets`.
- **Não feito de propósito (por pedido explícito):** nenhum PR aberto em `obsidianmd/obsidian-releases` ainda — isso fica pra quando o usuário decidir que quer tornar o plugin descobrível de verdade pelo Community Plugins.

### Auditoria pré-publicação (27/11/2026): segurança + aprovação no primeiro teste

Pedido do usuário: "me garanta que o nosso projeto esteja apto a ser publicado... não quero nenhum código comprometedor... garanta que esse vai ser aprovado no primeiro teste."

**Correção importante sobre o fluxo de publicação:** o comentário anterior sobre "abrir PR em obsidianmd/obsidian-releases" estava desatualizado — esse repositório tem PR desabilitado pra colaboradores externos. O fluxo real é via `community.obsidian.md` (site, login do próprio usuário com conta Obsidian + GitHub vinculado) — nenhum PR é aberto por código.

**Segurança (grep completo em `src/`):** nenhum segredo/chave/token real (só a palavra "token" usada como nome de variável de placeholder de imagem); nenhum caminho absoluto da máquina do usuário ou nome de usuário do Windows vazando no código; nenhum `eval`, `execSync`, chamada de rede fora de localhost. `gh api .../secret-scanning/alerts` retornou vazio.

**Auditoria completa com `eslint-plugin-obsidianmd`** (mesma regra que a diretoria do Obsidian roda no review automático — instalado localmente, config isolada sem os `ignores` do projeto, pra não mascarar nada):
- **Erro real encontrado e corrigido:** as duas views customizadas (`BookView`, `LibraryView`) injetavam `<style>` direto em `document.head` via JS — proibido pela diretoria (`no-forbidden-elements`). Todo o CSS foi movido pra um `styles.css` de verdade na raiz do projeto, carregado automaticamente pelo Obsidian ao lado do `main.js` — o código de injeção dinâmica foi removido por completo.
- `document.createElement` → `createEl()` global em todo código que já depende do Obsidian; mantido `document.createElement("canvas")` no `brailliant/converter.ts` vendorizado de propósito (usar `createEl` ali criaria uma dependência de runtime REAL do Obsidian nesse arquivo que o próprio comentário dele promete não ter).
- `el.style.prop = valor` → `el.setCssStyles({...})` em toda parte (barra de progresso, zoom de fonte, redimensionamento de canvas, transform de página).
- Heading cru na aba de configurações → `new Setting(...).setHeading()`.
- `processFrontMatter`'s callback é tipado `any` pela própria API do Obsidian — anotado explicitamente como `Record<string, unknown>` em todos os 5 call sites, removendo todo acesso "unsafe" sem introduzir nenhum `any` novo no código do plugin.
- Tipagem própria pro outline do `pdfjs-dist` (que usa `any[]` na própria definição recursiva) — `PdfOutlineNode` + `Parameters<...>` pra recuperar o tipo exato do argumento de `getPageIndex` sem precisar nomear um tipo não-exportado.
- Removidos 2 arquivos de teste standalone genuinamente mortos (`epub/test-entry.ts`, `pdf/test-entry.ts` — nunca fizeram parte do build real) e 2 constantes mortas.
- `workspace.activeLeaf` (depreciado) → `getActiveViewOfType(BookView) === this`.
- 7 avisos de `no-nodejs-modules` no `calibre/bridge.ts` silenciados DE VERDADE (não suprimidos) — um `if (!Platform.isDesktopApp) return null` logo antes de cada `require()` lazy, que o linter rastreia e para de reclamar, e que também é uma melhoria real de defesa em profundidade.
- Resultado final: **0 erros, 1 único aviso deliberado** (a criação de canvas no Brailliant vendorizado, mantida de propósito).
- `manifest.json` revisado: descrição não contém "Obsidian", `authorUrl` aponta pro perfil (não pro repo), `minAppVersion` (1.4.0) confirmado como suficiente pra todas as APIs reais usadas (nenhuma tem `@since` acima disso).
- Repositório: Issues habilitadas (padrão do `gh repo create`), nenhum `:has()`/`!important`/`display:contents` no CSS novo.
- Release `0.1.0` recriado (tag + assets) incluindo o novo `styles.css` — nenhum usuário tinha baixado a versão anterior (download count zerado em todos os assets), seguro sobrescrever.

### Bug real (27/11/2026): release ficou em Draft, submissão rejeitada

Usuário tentou submeter em `community.obsidian.md` e recebeu: "No release matches your manifest version". Causa real: o release `0.1.0` recriado na auditoria ficou marcado como **Draft** — invisível pra qualquer um sem acesso de escrita ao repo, inclusive o scanner da própria Obsidian, mesmo com tag e assets 100% corretos (`gh release view`, rodado como o dono autenticado, mostrava tudo normal, escondendo o problema).

- Corrigido com `gh release edit 0.1.0 --draft=false`.
- Validado de duas formas: `gh release list` (coluna `Latest`, não mais `Draft`) E a API pública sem autenticação (`curl https://api.github.com/repos/.../releases/tags/0.1.0`, `"draft": false`) — essa segunda é a que realmente importa, porque é o que um scanner externo (como o da Obsidian) de fato vê, diferente da CLI autenticada como dono.
- Lição registrada na skill `obsidian-plugin-development`: sempre conferir `isDraft` depois de criar/recriar um release, mesmo sem ter passado `--draft` explicitamente — uma sequência de delete+recreate de tag pode deixar o release em draft sem nenhum aviso.



---

## 7. Riscos conhecidos

- PDFs escaneados (sem texto real) não vão converter texto nenhum — plugin deve detectar (página sem `getTextContent` útil) e avisar, não gerar markdown vazio silenciosamente.
- Livros com DRM não vão abrir corretamente — mensagem de erro clara, sem tentativa de bypass.
- EPUBs "capengas" (metadata malformada, sem nav válido) são comuns na vida real — o parser do spine/manifesto precisa ser tolerante a XML malformado (usar `DOMParser` do browser, que já é bem tolerante, em vez de um parser XML estrito).
- Frontmatter sendo reescrito a cada leitura pode incomodar quem versiona o vault no git — oferecer a opção de guardar o estado de leitura no `data.json` do plugin em vez do frontmatter (trade-off: portabilidade entre máquinas vs. diffs limpos).

---

## 8. Estrutura de projeto

Clonar o scaffold do Brailliant (mesmo `esbuild.config.mjs`, `tsconfig.json`, `version-bump.mjs`, mesma filosofia de "plain TypeScript + esbuild, no framework"):

```
obsidian-feather-shelf/
  manifest.json          (id: feathershelf)
  package.json
  esbuild.config.mjs
  tsconfig.json
  src/
    main.ts              (comandos, menus, settings tab)
    epub/
      zip.ts             (parsing ZIP + DecompressionStream)
      opf.ts             (manifest/spine/metadata)
      toc.ts             (nav/ncx → índice)
      htmlToMd.ts        (conversor DOM→Markdown próprio)
    pdf/
      extract.ts         (wrapper fino sobre pdfjs-dist)
    readingState.ts       (resume, fonte, comentários helpers)
    braillant-bridge.ts   (integração opcional com o Brailliant)
```

---

## 9. Próximos passos imediatos (quando der sinal verde)

1. Confirmar nome final (Feathershelf ou outro da lista do §1).
2. Rodar a Fase 0 (spikes técnicos) pra validar `DecompressionStream` e `pdfjs-dist` antes de escrever o plugin de verdade.
3. Criar o scaffold do projeto (igual ao Brailliant).
4. Implementar Fase 1 (EPUB → Markdown) e testar com 2-3 EPUBs reais da sua biblioteca.

---

## 10. Review real do community.obsidian.md (28/11/2026) — correções pós-submissão

A primeira submissão real voltou com achados que a simulação local do `eslint-plugin-obsidianmd` (seção 41-52 do CHANGELOG) não pegou. Corrigidos item a item contra o relatório real, não contra a simulação:

- **Erro de versão do release** ("No release matches your manifest version") — causa raiz: a recriação anterior do release 0.1.0 reapontou a TAG pro commit errado (a recriação usou `git tag 0.1.0` sem `-f`, que falhou silenciosamente por já existir local, e o push seguinte empurrou a tag antiga). Corrigido apagando tag local+remota e recriando com `git tag 0.1.0 HEAD` explícito — confirmado via `gh release view --json tagName,targetCommitish` que a tag aponta pro commit certo.
- **`minAppVersion` desatualizado** (`1.4.0` → `1.4.4`, `processFrontMatter` é `@since 1.4.4`) + `versions.json` corrigido de conteúdo malformado pra `{"0.1.0":"1.4.4"}`.
- **Heading duplicando o nome do plugin** na aba de configurações — removido.
- **`import()` dinâmico com `any`** — tipado via `type PdfEngineModule = typeof import(...)`.
- **`calibre/bridge.ts`**: retipado sem `any` cru de `require()`; guard `Platform.isDesktopApp` movido pra DENTRO de cada função que chama `require()` (não só no chamador).
- **`editor.cm` (CodeMirror 6) com `any`** — interface própria `CmViewLike`.
- **`AnchorMap` como `interface` com index signature quebrava a inferência de `Object.entries()`** (caía no overload `[string, any][]`) — trocado por `type AnchorMap = Record<string, number>`. Mesmo problema em `cache?.blocks ?? {}` (união com `{}` genérico) — corrigido com anotação explícita `Record<string, BlockCache>`.
- **Dois `addEventListener("change", async () => {...})`** retornando Promise onde `void` era esperado — callback externo virou síncrono, chamando uma IIFE `async` interna marcada com `void`.
- **`loadSettings()` espalhando `await this.loadData()` (tipo `any` da própria API) direto no `Object.assign`** — corrigido com um cast único logo após o await.
- **Dois `setTimeout` sem `window.`** e um `as any` desnecessário — corrigidos.
- **Achado arquitetural real, não cosmético**: o release tinha `pdf-engine.js`/`pdf.worker.js` como arquivos soltos — o instalador oficial do Community Plugins só baixa `manifest.json`/`main.js`/`styles.css` de um release, então esses dois arquivos NUNCA chegariam no disco de quem instala pelo caminho oficial, quebrando a conversão de PDF silenciosamente pra essas pessoas. Resolvido embutindo os dois como texto base64 dentro do próprio `main.js`: `esbuild.config.mjs` agora builda o `pdfjs-dist`/worker EM MEMÓRIA (`write:false`) e gera `src/pdf/embedded-assets.ts` (committado, do mesmo jeito que `main.js` já é) antes de buildar o `main.ts` que importa dele. Em runtime, `loadPdfEngine()` decodifica o base64, cria `Blob`+`URL.createObjectURL()` e faz `import()` dinâmico/configura o Worker a partir daí — só na primeira conversão de PDF, mantendo o custo de boot zero pra quem nunca usa. **Validado de ponta a ponta antes de publicar**: gerado um PDF de teste real via Calibre, servido os artefatos reais extraídos do `main.js` buildado num servidor HTTP local, e rodado tudo num browser real (Chromium) — `import()` ESM de `blob:` URL, Worker clássico de `blob:` URL, round-trip base64/UTF-8, e a conversão de PDF propriamente dita, todos confirmados funcionando com o código real (não um teste de brinquedo).
- Release `0.1.0` recriado com só 3 arquivos (`manifest.json`, `main.js`, `styles.css`); `pdf-engine.js`/`pdf.worker.js` removidos do repositório e adicionados ao `.gitignore` (não são mais gerados como arquivos soltos).
- Pendência aberta, não-bloqueante: recomendação (não erro) de artifact attestations nos assets do release — exigiria um workflow de CI assinado em vez de `gh release create` manual; deixado pra uma iteração pós-lançamento.
