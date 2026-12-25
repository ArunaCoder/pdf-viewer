# Novidades

O que muda para quem usa o Violeta PDF, da versão mais nova para a mais antiga. O formato é o do [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e a numeração, a do [SemVer](https://semver.org/lang/pt-BR/). As notas de cada versão saem daqui: são elas que o app mostra ao oferecer uma atualização.

## [Não lançado]

### Novo

- Anotações: realçar, escrever, desenhar e inserir imagem, com comentário, cor e desfazer. Elas ficam no PDF, e qualquer leitor as mostra.
- Lista dos comentários do documento, com autor, data, trecho e respostas, e filtro.
- Marcadores próprios nas páginas, com nome, guardados neste computador.
- Formulários: preencher e salvar no próprio arquivo ou numa cópia, com pergunta antes de fechar sem salvar.
- Impressão com escolha de páginas, folha e ajuste, com o que foi preenchido no papel.
- Extrair páginas para um PDF novo, escolhidas pelo número ou nas miniaturas, com `Ctrl` e `Shift`, e juntar vários PDFs num só, sem mudar os originais.
- Muitas abas: a faixa rola, uma lista mostra todas, e elas mudam de lugar com o mouse ou o teclado. `Ctrl+Shift+T` reabre a que foi fechada, na mesma página.
- Os recentes ficam a um clique também com um documento aberto, e a lista diz qual arquivo sumiu ou está fora de alcance.
- Quando outro programa grava de novo o arquivo aberto, a aba mostra a versão nova na mesma página. Com alteração por salvar, ela só avisa.
- O app lembra onde a leitura de cada documento parou, as abas e o lugar da janela. Com "Lembrar os documentos abertos" desligado, ele não guarda quais foram abertos, nem quando fecha para se atualizar: as abas não voltam, e a pergunta avisa antes.
- Assinaturas digitais: aviso de documento assinado e lista do que cada assinatura abrange.
- Prévia de documentos `.docx` e `.odt` anexados, com a numeração das cláusulas e o aviso do que não aparece.
- Muitos anexos de uma vez: filtrar, ordenar, marcar vários e salvar só os marcados. O que pode executar código já aparece marcado na lista.
- O portfólio PDF abre direto nos arquivos, com as pastas, e o documento abre como ele pede na primeira vez.
- Propriedades dizem a segurança do documento, as restrições do autor e os padrões que ele diz seguir.
- A busca mostra a lista das ocorrências na barra lateral, com o trecho em volta e a página de cada uma, e pode diferenciar acentos e destacar só a ocorrência atual.
- O sumário marca a seção em leitura, abre e fecha todos os níveis de uma vez e se percorre pelo teclado. A barra lateral muda de largura e a lembra.
- Tela cheia de verdade, com `F11`: só o documento. A barra volta com o mouse no alto da tela ou pelo teclado, a página e o zoom aparecem por um instante quando mudam, e o `Esc` sai.
- Apresentação, com `Ctrl+L`: uma página por vez no fundo preto, que passa com o clique, as setas ou o espaço.
- A mão, que arrasta a página; o zoom por área; e o zoom digitado na barra.
- Copiar uma região da página como imagem, com as anotações, e exportar o texto do documento para um arquivo.
- Links mostram para onde levam antes de abrir.
- O leitor de tela diz a página pedida, o documento em foco e o nome dos campos do formulário, com o atalho de cada item dos menus.
- Configurações, lista de atalhos e tela Sobre, com o diagnóstico para copiar quando algo dá errado.
- Voltar e avançar depois de um salto no documento, e os números de página do próprio documento.
- O instalador registra o Violeta entre os leitores de PDF do Windows sem tomar o lugar do que já é o padrão. Quem quiser torná-lo o padrão tem um botão nas Configurações.

### Mudou

- A barra ficou mais baixa e mais curta. O modo de página tem um botão só, com desenhos, que também gira as páginas; um botão alterna a largura e a página inteira; o tema e a leitura noturna estão em "Aparência"; e "Mais opções" ficou com o que se faz com o arquivo.
- Com muitas abas, só os cinco documentos mais recentes ficam carregados. Os outros soltam a memória e, escolhidos, voltam à mesma página; o que tem alteração nunca é solto.
- O programa se chama Violeta PDF também na lista de aplicativos do Windows, e o instalador fala português.
- Quem tinha escolhido a versão anterior como leitor padrão precisa escolher de novo, uma vez.
- A leitura noturna deixa as fotografias como são, e escurece também os campos do formulário.
- Na busca, um contorno marca a ocorrência atual, e a palavra se lê por baixo do destaque.

### Consertado

- Um PDF com uma página danificada mostra as outras.
- Gravar nunca deixa um arquivo pela metade, nem passa por cima do que outro programa salvou no meio-tempo.
- O anexo editado em outro programa não é apagado.
- Várias abas com o mesmo formulário não se misturam mais.
- Quando vários arquivos não abrem, um aviso só conta todos, com o motivo de cada um. Os avisos ocupam menos da página, ficam o tempo de ler e se alcançam com F6.
- No alto contraste do Windows se veem o foco, o que está marcado, os pontos das abas e a borda das páginas, e o realce mantém a cor escolhida.
- Na aba apertada, o nome é cortado no meio, e se vê qual é o documento.
- Links e itens do sumário que mandam imprimir, ir à última página ou abrir um anexo funcionam, e os que não dá para seguir dizem isso. O botão do meio do mouse abre os links de fora.

### Segurança

- Anexos que executam código, imagens de disco e documentos do Office com macro não são entregues ao Windows; os de risco pedem confirmação.
- A página que desenha o PDF só alcança o que usa, e não sai do app.
- Abrir um PDF tem limite de tempo e de memória.

## [0.1.0] - 2026-11-06

A primeira versão: leitura de PDF em abas, busca, miniaturas e sumário, e os anexos do documento, para ver, salvar ou abrir.
