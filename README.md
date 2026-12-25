# Violeta PDF

Leitor de PDF para Windows (Rust + Tauri 2) que lê **e entrega** os arquivos que vêm dentro do PDF: documentos de texto, imagens, outros PDFs.

O instalador está na [página de versões](https://github.com/ArunaCoder/pdf-viewer/releases/latest). Ele ainda não tem certificado, e o Windows avisa antes de abrir: clique em **Mais informações** e em **Executar assim mesmo**.

## O que ele faz

- **Leitura completa**: rolagem contínua, horizontal, com várias páginas por linha ou uma página por vez; páginas lado a lado; zoom digitado, por área, pela roda com `Ctrl` ou ajustado à largura e à página; rotação; a mão, que arrasta a página; seleção e cópia de texto; links internos.
- **Tela cheia**, só com o documento: a barra volta com o mouse no alto da tela ou pelo teclado. **Apresentação**, uma página por vez no fundo preto. Só a pessoa liga as duas, nunca o PDF.
- **Tela dividida**: dois documentos abertos lado a lado, para comparar, ou um em cima do outro na janela estreita, com o espaço de cada um à escolha. A barra, os atalhos e a busca são do que está em uso, marcado na tela: o último em que se clicou ou se pôs o foco. Os dois podem **rolar juntos**, guardando a diferença que havia entre eles.
- **Levar o conteúdo**: qualquer região da página vai como imagem para a área de transferência, com as anotações, e o texto do documento inteiro, para um arquivo `.txt`. Um trecho selecionado se copia também com a referência: o nome do arquivo e a página. Se o autor pediu que o conteúdo não seja copiado, o Violeta diz.
- **Navegação**: miniaturas desenhadas sob demanda, sumário (outline) em árvore que marca a seção em leitura, campo de página, voltar e avançar. A barra lateral muda de largura, pelo mouse e pelo teclado, e a lembra.
- **Anotações**: realçar, escrever, desenhar e inserir imagem, com cor e espessura, comentário, desfazer e refazer; vão para o PDF e qualquer leitor as mostra. O documento cujo autor não permite anotar continua como está, com o motivo.
- **Comentários**: lista do que há de anotado no documento, com autor, data, trecho e respostas, e filtro por texto, tipo e autor; cada item leva à página.
- **Marcadores** próprios, com nome, ao lado do sumário. Ficam guardados neste computador, fora do PDF, e saem junto com os recentes.
- **Busca** no texto com a lista das ocorrências — o trecho em volta e a página de cada uma —, contador, destaque de todas ou só da atual, maiúsculas, acentos e palavras inteiras.
- **Leitor padrão só se a pessoa quiser**: instalado, o Violeta aparece em "Abrir com" e em Configurações > Aplicativos padrão do Windows, sem tomar o lugar de quem já abria os PDFs. Um botão nas Configurações dele leva até lá.
- **Abas** que mudam de lugar com o mouse ou o teclado e, quando não cabem, rolam e se abrem de uma lista; a aba fechada volta ao lugar e à página com `Ctrl+Shift+T`, e os recentes ficam a um clique mesmo com um documento aberto. Arrastar e soltar, "Abrir com" / duplo clique (associação `.pdf`) e instância única — o segundo arquivo abre numa aba nova, e o que já está aberto volta para a frente. O recente de um pendrive ou servidor fora do ar continua na lista, com o motivo.
- **Continua de onde parou**: cada documento volta à página, ao zoom e aos modos em que foi deixado, e o Violeta reabre as abas e a janela como estavam. Se ele não fechou direito da última vez, pergunta antes de reabrir. Tudo fica só no computador. O que diz respeito aos documentos pode ser desligado nas Configurações, e some com "Limpar", nos recentes, ou "Apagar", nas Configurações.
- **Muitas abas sem pesar**: só os documentos mais recentes ficam carregados. A aba que há muito não se vê solta o dela e, escolhida, volta à mesma página; a que tem alteração nunca é solta.
- **Acompanha o arquivo**: quando outro programa grava de novo o arquivo aberto, a aba passa para a versão nova na mesma página. Se há alteração por salvar, ela só avisa, e nada se perde. O Violeta não prende o arquivo.
- **Links de fora** mostram o destino e só abrem depois de uma pergunta, que avisa quando o texto do link mostra outro endereço. Um site pode ser liberado, e a liberação, desfeita nas Configurações.
- **Formulários**: preencher e **salvar no próprio arquivo** ou numa cópia. O original só é trocado depois de o novo estar inteiro no disco, e nunca por cima do que outro programa gravou no meio-tempo; fechar a aba ou a janela com alterações pergunta antes.
- **Formulários que calculam**: totais, formato e conferência dos campos, com número e data à brasileira (`1.234,56`), quando o PDF os traz. O código que faz isso veio do PDF, e por isso corre num interpretador isolado: só alcança os campos do formulário, não a internet, o computador nem os outros documentos, e é interrompido se demorar. Só começa quando a pessoa muda um campo; não corre em documento assinado, e pode ser desligado nas Configurações. Quando um total não pôde ser feito, uma faixa pede para conferir. O botão que calcula ou limpa com código próprio fica sem efeito, e as opções de uma lista são sempre as do arquivo.
- **Assinaturas digitais**: aviso de documento assinado e, a pedido, a **conferência** de cada assinatura, em três respostas separadas: se o conteúdo é o que foi assinado, de quem é o certificado e se quem o emitiu é reconhecido, e o que entrou no arquivo depois dela. O que não dá para conferir se diz assim, com o motivo. A conferência não usa a rede, e por isso não diz se o certificado foi cancelado; carimbos de tempo não são conferidos, e a data é a que o arquivo declara. Quem responde pelo emissor é o Windows; quando ele não o conhece, o Violeta o procura nas raízes da **ICP-Brasil** e do **gov.br**, que traz consigo, e diz que foi ele quem reconheceu. A assinatura da ICP-Brasil que não traz no arquivo os certificados entre a pessoa e a raiz ainda pode aparecer com o emissor não reconhecido.
- **PDF protegido** por senha (a mesma senha libera a leitura dos anexos).
- **Anexos**, pelos três caminhos do formato — árvore `EmbeddedFiles`, arquivos associados `/AF` (PDF/A-3, PDF 2.0) e anotações de clipe nas páginas:
  - lista com tipo, tamanho, descrição e página de origem, que aguenta milhares de arquivos, com filtro, ordem e seleção de vários; o que pode executar código já aparece marcado nela;
  - **busca no conteúdo**, a partir de três anexos: PDF, `.docx`, `.odt`, texto, HTML e XML, com as mesmas regras da busca no documento. Mostra em quais arquivos o termo aparece, quantas vezes e um trecho, e abre cada um na primeira ocorrência. Imagem, planilha, arquivo com senha, digitalizado, danificado ou grande demais fica numa lista de não buscados, com o motivo, e "não aparece em nenhum" só é dito quando todos foram lidos por inteiro;
  - **portfólio PDF** abre direto nos arquivos, com as pastas e o arquivo inicial em destaque;
  - **pré-visualização** de imagem e texto; anexo PDF abre **em nova aba** (e os anexos dele também), um por vez ou todos os PDFs juntos;
  - **pré-visualização de leitura** de `.docx` e `.odt` — títulos, numeração das cláusulas, tabelas, caixas de texto, notas, cabeçalho e rodapé, alterações controladas e imagens —, que avisa o que não mostra e o número que não pôde calcular, com o formato decidido pelo conteúdo, macros só avisadas e nada externo buscado;
  - **salvar** um, no lugar escolhido, ou vários numa pasta — os selecionados ou **todos** —, sem sobrescrever arquivo existente;
  - **relação em CSV**, de todos ou dos selecionados, que o Excel em português abre com dois cliques: nome, tipo, tamanho, datas como o PDF as declara, descrição, situação e SHA-256. O anexo que não pôde ser lido inteiro vai sem SHA-256 e com o motivo, e a lista incompleta diz isso no próprio arquivo;
  - **abrir com o aplicativo padrão**: recusado para o que executa código, inclusive Office com macro e imagem de disco; páginas da web, compactados e Office antigo abrem só depois de uma confirmação. A cópia aberta é somente leitura, e a que alguém editou nunca é apagada pelo Violeta;
  - **conferência** contra o tamanho e o MD5 que o PDF declara, com aviso quando o anexo está danificado ou incompleto;
  - arquivos citados mas não embutidos aparecem à parte, e a lista que não pôde ser lida inteira diz isso.
- **Impressão** com as páginas, a folha e o ajuste escolhidos no Violeta; campos preenchidos, anotações e rotação vão para o papel, e a restrição do autor é respeitada.
- **Extrair páginas** para um PDF novo, pelos números do próprio documento ou selecionadas nas miniaturas, e **juntar PDFs** na ordem escolhida. O original nunca muda; antes de gravar, o Violeta diz o que o arquivo novo perde (assinaturas, sumário, senha), e a restrição do autor é respeitada.
- **Mostrar na pasta** no aviso de tudo o que se grava numa cópia ou num arquivo novo: cópia, páginas extraídas, texto, anexos e a relação deles.
- **Menu do botão direito** próprio, sobre seleção, link, página, aba e campo de texto.
- **Abre como o documento pede** na primeira vez — sumário, anexos, páginas lado a lado, página inicial — e, depois, como foi deixado. Imprimir, tela cheia, link e script ao abrir ficam sem efeito.
- **Propriedades**: metadados, idioma, senha, restrições do autor e os padrões que o arquivo diz seguir (PDF/A, PDF/UA, PDF/X), sempre como declaração dele: o Violeta não os confere.
- Leitura noturna; tema claro, escuro ou o do Windows.
- Configurações: tema; zoom, rolagem, páginas lado a lado, painel e leitura noturna com que os documentos abrem; aviso de anexos; cálculos dos formulários; o nome que vai nas anotações; sites liberados; leitor padrão; e o que o Violeta guarda sobre a leitura.
- **Quando algo dá errado**, a tela Sobre copia um diagnóstico — as versões e o fim do log, sem nomes nem caminhos de arquivo — para a pessoa mandar a quem ajuda. Nada sai do computador sozinho.
- **Rede**: o Violeta não a usa, com uma exceção, a **atualização automática**, que está pronta e ainda desligada. Quando for ligada, ele pergunta ao GitHub, no máximo uma vez por dia, qual é a versão mais nova, sem mandar nada sobre a pessoa ou os documentos. A versão nova só é instalada com o sim dela, depois de conferida a assinatura e resolvido o que estava por salvar. As abas voltam, menos as dos documentos que o Violeta não pode guardar — todos, com "Lembrar os documentos abertos" desligado —, e a pergunta avisa antes. A procura pode ser desligada nas Configurações.

## Atalhos

| Para | Teclas |
|---|---|
| Arquivo | `Ctrl+O` abrir · `Ctrl+S` salvar · `Ctrl+Shift+S` salvar cópia · `Ctrl+P` ou `Ctrl+Shift+P` imprimir · `Ctrl+Shift+E` extrair páginas · `Ctrl+Shift+J` juntar PDFs · `Ctrl+Shift+X` exportar o texto · `F5` recarregar do disco · `Ctrl+D` propriedades |
| Abas | `Ctrl+Tab` ou `Ctrl+PageDown` próxima · `Ctrl+Shift+Tab` ou `Ctrl+PageUp` anterior · `Alt+1` a `Alt+8` a daquele lugar · `Alt+9` última · `Ctrl+Shift+PageUp` e `Ctrl+Shift+PageDown` mudar de lugar · `Ctrl+W` ou `Ctrl+F4` fechar · `Ctrl+Shift+T` reabrir a fechada |
| Páginas | `Ctrl+G` ir para a página · `N` ou `J` próxima · `P` ou `K` anterior · `Home` primeira · `End` última · `Alt+←` voltar · `Alt+→` avançar (também nos botões laterais do mouse) · `Ctrl+B` marcar a página |
| Leitura | `PageDown` ou `Espaço` desce uma tela · `PageUp` ou `Shift+Espaço` sobe · `↓` `↑` `→` `←` rolam |
| Mouse na página | `V` selecionar texto · `H` mão, que arrasta a página · `Espaço` apertado, a mão enquanto dura · `Z` zoom por área · `Ctrl+Shift+C` copiar região · `Ctrl+A` selecionar tudo |
| Anotação | `Ctrl+E` abrir ou fechar a barra · `Ctrl+H` realçar o texto selecionado · `Ctrl+Z` desfazer · `Ctrl+Y` ou `Ctrl+Shift+Z` refazer · setas e `Delete` movem e apagam o que está selecionado · `Esc` volta à leitura |
| Busca | `Ctrl+F` buscar · `F3` próxima ocorrência · `Shift+F3` anterior (também na prévia do anexo achado pela busca) |
| Zoom | `Ctrl +` aumentar · `Ctrl −` diminuir · `Ctrl+0` página inteira · `Ctrl+1` tamanho real · `Ctrl+2` ajustar à largura |
| Página | `Ctrl+R` girar à direita · `Ctrl+Shift+R` girar à esquerda · `Ctrl+Shift+N` leitura noturna |
| Janela | `F4` painel lateral · `Ctrl+Shift+A` anexos · `Ctrl+Shift+D` dividir a tela, ou desfazer a divisão · `Ctrl+Shift+L` rolar juntos os dois documentos · `F6` e `Shift+F6` próxima área e anterior · `F11` tela cheia · `Ctrl+L` apresentação · `Ctrl+,` configurações · `F1` ou `?` lista de atalhos |

O `Esc` desfaz uma coisa por vez: fecha o menu ou o diálogo, larga a ferramenta em uso, encerra a busca e, por último, sai da apresentação ou da tela cheia. Na apresentação, clique, setas, `Espaço`, `PageDown` e `Enter` passam a página, e `PageUp` e `Backspace` voltam.

Na tela dividida, o `F6` passa de um documento ao outro. Na divisória entre eles, que o `Tab` alcança, as setas mudam o espaço de cada um, `Home` e `End` vão ao mínimo e `Enter`, ou dois cliques, iguala os dois.

Nas listas da barra lateral — miniaturas, sumário, ocorrências da busca e comentários —, as setas, `PageUp`, `PageDown`, `Home` e `End` andam pelos itens e `Enter` vai ao escolhido. Nas miniaturas, `Ctrl` e `Shift` com o clique, `Shift` com as setas, `Ctrl+Espaço` e `Ctrl+A` selecionam páginas para extrair. No sumário, `→` abre um nível, `←` o fecha, e digitar o começo do título o acha. No campo de busca, `↓` desce para a lista. Na lista de anexos, `←` e `→` passam pelos botões da linha, `Shift+Espaço` marca o anexo, `Ctrl+A` marca todos os que aparecem, e digitar o começo do nome o acha.

Os nomes e as teclas vêm de uma tabela só, `apps/viewer/src/commands.ts`: menus, dicas e teclado a leem, e um teste confere esta lista contra ela.

## Estrutura

```text
crates/pdf-attachments/   núcleo puro (sem Tauri, sem disco): lê, classifica e extrai anexos, e lê as assinaturas
  src/                    leitor de custo limitado, índice, travessia, datas PDF, nome seguro, tipo de arquivo, decodificação, portfólio
  tests/                  PDFs montados em memória para cada caso, mais um acervo de outros produtores em corpus/
  examples/sample_pdf.rs  gera um PDF de amostra com anexos de todos os tipos
crates/office-preview/    núcleo puro: lê .docx e .odt como entrada hostil e devolve blocos com tipo
crates/signature-check/   confere as assinaturas: as regras e a cadeia até as raízes brasileiras são daqui; a conta e as demais raízes, do Windows
  roots/                  raízes da ICP-Brasil e do gov.br; como atualizá-las está em docs/raizes.md
  samples/                PDFs assinados com certificados de teste, gerados por apps/viewer/scripts/signed-samples.ts
apps/viewer/              o app
  src/                    webview TypeScript (pdf.js, que também monta os PDFs novos), design system em styles/
  e2e/                    testes de interface: o webview compilado no navegador, com o Rust simulado
  scripts/                licenças de terceiros, prova do instalador, notas de lançamento e PDFs assinados de teste
  src-tauri/              casca Rust: comandos IPC, documentos, preferências, recentes, escrita segura
    installer/            textos e registro no Windows do instalador NSIS
```

Por que o pdf.js renderiza e o Rust lê os anexos: os motores de renderização maduros em Rust embrulham C/C++ (MuPDF, PDFium), que a estação de build não compila. O pdf.js é o renderizador mais completo disponível no webview, e os anexos — onde mora o risco de segurança — ficam com o Rust, testado e com as réguas no núcleo.

## Requisitos

Windows com o Microsoft Edge WebView2 na versão 147 ou mais nova. O instalador o atualiza quando precisa, e o Violeta explica o que fazer se encontrar um mais antigo.

## Desenvolvimento

É preciso ter o [Node](https://nodejs.org) 22.18 ou mais novo, o [Rust](https://rustup.rs) pelo `rustup`, que instala sozinho a versão de `rust-toolchain.toml`, e, para o portão, o `cargo-deny` (`cargo install cargo-deny --locked`).

```bash
npm install && npm --prefix apps/viewer install
npm run app                 # tauri dev
npm run gate                # o portão da entrega
npm run ts:e2e              # só os testes de interface (exige npm run build:web antes)
npm run licenses            # reescreve o aviso de licenças, depois de mudar uma dependência
npm run app:build           # instalador NSIS

# um PDF de amostra para testar à mão
cargo run -p pdf-attachments --example sample_pdf -- amostra.pdf
```

Na estação sem Visual Studio, o alvo MSVC compila via xwin + `rust-lld`, configurado no `.cargo/config.toml` local (ignorado pelo git).

No GitHub, o portão roda em Windows a cada pull request (`.github/workflows/ci.yml`), e a checagem de vulnerabilidades, toda semana. Quando algo do instalador muda, `installer.yml` o monta, instala, abre um PDF, reinstala e desinstala. Fora do Windows, os testes de interface usam o Chromium do Playwright: `npx --prefix apps/viewer playwright install chromium`.

A versão do Violeta mora num lugar só, `[workspace.package]` no `Cargo.toml` da raiz, e o que muda em cada uma está em [CHANGELOG.md](CHANGELOG.md). Como lançar uma, e como ligar a atualização automática, está em [docs/lancamento.md](docs/lancamento.md).

As regras de desenvolvimento estão em [AGENTS.md](AGENTS.md).

## Licença

© 2026 Violeta. Todos os direitos reservados. O código está aqui para ser lido; copiar, modificar ou redistribuir depende de autorização. Os termos estão em [LICENSE](LICENSE), e não alcançam as partes de terceiros, que seguem as licenças dos autores delas (`apps/viewer/public/licenses.txt`).
