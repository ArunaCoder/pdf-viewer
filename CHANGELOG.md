# Novidades

O que muda para quem usa o Violeta PDF, da versão mais nova para a mais antiga. O formato é o do [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e a numeração, a do [SemVer](https://semver.org/lang/pt-BR/). As notas de cada versão saem daqui: são elas que o app mostra ao oferecer uma atualização.

## [Não lançado]

### Novo

- Anotações: realçar, escrever, desenhar e inserir imagem, com comentário, cor e desfazer. Elas ficam no PDF, e qualquer leitor as mostra.
- Lista dos comentários do documento, com autor, data, trecho e respostas, e filtro.
- Marcadores próprios nas páginas, com nome, guardados neste computador.
- Formulários: preencher e salvar no próprio arquivo ou numa cópia, com pergunta antes de fechar sem salvar.
- Formulários que calculam: o total se refaz quando se muda um campo, com número e data à brasileira, e vai para o arquivo e o papel. O valor que o campo não aceita volta ao anterior, com o motivo. Quando a conta não pôde ser feita, o app avisa. Pode ser desligado nas Configurações.
- Impressão com escolha de páginas, folha e ajuste, com o que foi preenchido no papel.
- Extrair páginas para um PDF novo e juntar vários PDFs num só, sem mudar os originais.
- Muitas abas: a faixa rola, uma lista mostra todas, e elas mudam de lugar com o mouse ou o teclado. `Ctrl+Shift+T` reabre a que foi fechada, na mesma página.
- Os recentes ficam a um clique também com um documento aberto, e a lista diz qual arquivo sumiu ou está fora de alcance.
- Quando outro programa grava de novo o arquivo aberto, a aba mostra a versão nova na mesma página. Com alteração por salvar, ela só avisa.
- O app lembra onde a leitura de cada documento parou, as abas e o lugar da janela. Com "Lembrar os documentos abertos" desligado, ele não guarda quais foram abertos, nem quando fecha para se atualizar: as abas não voltam, e a pergunta avisa antes.
- Assinaturas digitais: aviso de documento assinado e conferência de cada assinatura, que diz se o conteúdo é o que foi assinado, de quem é o certificado e se algo entrou no arquivo depois. As do gov.br e da ICP-Brasil são reconhecidas mesmo quando o Windows não conhece quem emitiu o certificado, desde que se chegue à raiz com o que vem no arquivo e no app. Ela não usa a rede, e não diz se um certificado foi cancelado.
- Prévia de documentos `.docx` e `.odt` anexados, com a numeração das cláusulas e o aviso do que não aparece.
- Muitos anexos de uma vez: filtrar, ordenar, marcar vários e salvar só os marcados. O que pode executar código já aparece marcado na lista.
- Buscar dentro dos anexos: o painel diz em quais arquivos um nome, um número ou um trecho aparece, quantas vezes, e abre o arquivo naquele ponto. O que não pôde ser buscado aparece à parte, com o motivo.
- O portfólio PDF abre direto nos arquivos, com as pastas, e o documento abre como ele pede na primeira vez.
- Propriedades dizem a segurança do documento, as restrições do autor e os padrões que ele diz seguir.
- A busca mostra a lista das ocorrências na barra lateral, com o trecho em volta e a página de cada uma, e pode diferenciar acentos e destacar só a ocorrência atual.
- O sumário marca a seção em leitura, abre e fecha todos os níveis de uma vez e se percorre pelo teclado. A barra lateral muda de largura e a lembra.
- Links mostram para onde levam antes de abrir.
- Configurações, lista de atalhos e tela Sobre, com o diagnóstico para copiar quando algo dá errado.
- Voltar e avançar depois de um salto no documento, e os números de página do próprio documento.
- O instalador registra o Violeta entre os leitores de PDF do Windows sem tomar o lugar do que já é o padrão. Quem quiser torná-lo o padrão tem um botão nas Configurações.

### Mudou

- Com muitas abas, só os cinco documentos mais recentes ficam carregados. Os outros soltam a memória e, escolhidos, voltam à mesma página; o que tem alteração nunca é solto.
- O programa se chama Violeta PDF também na lista de aplicativos do Windows, e o instalador fala português.
- Quem tinha escolhido a versão anterior como leitor padrão precisa escolher de novo, uma vez.

### Consertado

- Um PDF com uma página danificada mostra as outras.
- Gravar nunca deixa um arquivo pela metade, nem passa por cima do que outro programa salvou no meio-tempo.
- O anexo editado em outro programa não é apagado.
- Várias abas com o mesmo formulário não se misturam mais.
- O campo preenchido não volta a mostrar o texto antigo quando se rola para longe e se volta.

### Segurança

- Anexos que executam código, imagens de disco e documentos do Office com macro não são entregues ao Windows; os de risco pedem confirmação.
- A página que desenha o PDF só alcança o que usa, e não sai do app.
- Abrir um PDF tem limite de tempo e de memória.
- O código que um formulário traz só alcança os campos dele, corre isolado e com limite de tempo e de memória, e nunca ao abrir o documento.

## [0.1.0] - 2026-11-06

A primeira versão: leitura de PDF em abas, busca, miniaturas e sumário, e os anexos do documento, para ver, salvar ou abrir.
