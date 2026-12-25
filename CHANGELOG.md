# Novidades

O que muda para quem usa o Violeta PDF, da versão mais nova para a mais antiga. O formato é o do [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e a numeração, a do [SemVer](https://semver.org/lang/pt-BR/). As notas de cada versão saem daqui: são elas que o app mostra ao oferecer uma atualização.

## [0.2.0] - 2026-12-25

Para instalar, baixe o arquivo que termina em `setup.exe`. O Windows avisa que protegeu o computador, porque o programa ainda não tem certificado: clique em **Mais informações** e em **Executar assim mesmo**.

Esta versão ainda não se atualiza sozinha: a próxima se instala à mão, por cima dela.

### Novo

- Anotações: realçar, escrever, desenhar e inserir imagem, com comentário, cor e desfazer. Elas ficam no PDF, e qualquer leitor as mostra.
- Lista dos comentários do documento, com autor, data, trecho e respostas, e filtro.
- Marcadores próprios nas páginas, com nome, guardados neste computador.
- Formulários: preencher e salvar no próprio arquivo ou numa cópia, com pergunta antes de fechar sem salvar.
- Formulários que calculam: o total se refaz quando se muda um campo, com número e data à brasileira, e vai para o arquivo e o papel. O valor que o campo não aceita volta ao anterior, com o motivo. Quando a conta não pôde ser feita, o Violeta avisa. Pode ser desligado nas Configurações.
- Impressão com escolha de páginas, folha e ajuste, com o que foi preenchido no papel.
- Extrair páginas para um PDF novo, escolhidas pelo número ou nas miniaturas, com `Ctrl` e `Shift`, e juntar vários PDFs num só, sem mudar os originais.
- Muitas abas: a faixa rola, uma lista mostra todas, e elas mudam de lugar com o mouse ou o teclado. `Ctrl+Shift+T` reabre a que foi fechada, na mesma página.
- Os recentes ficam a um clique também com um documento aberto, e a lista diz qual arquivo sumiu ou está fora de alcance.
- Quando outro programa grava de novo o arquivo aberto, a aba mostra a versão nova na mesma página. Com alteração por salvar, ela só avisa.
- O Violeta lembra onde a leitura de cada documento parou, as abas e o lugar da janela. Com "Lembrar os documentos abertos" desligado, ele não guarda quais foram abertos, nem quando fecha para se atualizar: as abas não voltam, e a pergunta avisa antes.
- Assinaturas digitais: aviso de documento assinado e conferência de cada assinatura, que diz se o conteúdo é o que foi assinado, de quem é o certificado e se algo entrou no arquivo depois. As do gov.br e da ICP-Brasil são reconhecidas mesmo quando o Windows não conhece quem emitiu o certificado, desde que se chegue à raiz com o que vem no arquivo e no Violeta. Ela não usa a rede, e não diz se um certificado foi cancelado.
- Prévia de documentos `.docx` e `.odt` anexados, com a numeração das cláusulas e o aviso do que não aparece.
- Muitos anexos de uma vez: filtrar, ordenar, marcar vários e salvar só os marcados. O que pode executar código já aparece marcado na lista.
- Buscar dentro dos anexos: o painel diz em quais arquivos um nome, um número ou um trecho aparece, quantas vezes, e abre o arquivo naquele ponto. O que não pôde ser buscado aparece à parte, com o motivo.
- Relação dos anexos numa planilha, com nome, tipo, tamanho, datas, descrição e o SHA-256 de cada um, de todos ou só dos marcados. O que não pôde ser lido inteiro vai com o motivo no lugar do SHA-256.
- Abrir de uma vez, em abas, os PDFs anexados: todos ou só os marcados. O que não abrir é dito, com o motivo.
- O aviso de que um arquivo foi salvo tem "Mostrar na pasta".
- O portfólio PDF abre direto nos arquivos, com as pastas, e o documento abre como ele pede na primeira vez.
- Propriedades dizem a segurança do documento, as restrições do autor e os padrões que ele diz seguir.
- A busca mostra a lista das ocorrências na barra lateral, com o trecho em volta e a página de cada uma, e pode diferenciar acentos e destacar só a ocorrência atual.
- O sumário marca a seção em leitura, abre e fecha todos os níveis de uma vez e se percorre pelo teclado. A barra lateral muda de largura e a lembra.
- Tela cheia de verdade, com `F11`: só o documento. A barra volta com o mouse no alto da tela ou pelo teclado, a página e o zoom aparecem por um instante quando mudam, e o `Esc` sai.
- Apresentação, com `Ctrl+L`: uma página por vez no fundo preto, que passa com o clique, as setas ou o espaço.
- Tela dividida, com `Ctrl+Shift+D` ou "Abrir ao lado", no menu da aba: dois documentos à vista, para comparar, cada um com a página, o zoom e os painéis dele. Com "Rolar juntos", um acompanha o outro.
- A mão, que arrasta a página; o zoom por área; e o zoom digitado na barra. Com o espaço apertado, a mão vale na hora, seja qual for a ferramenta em uso; o toque no espaço continua descendo uma tela.
- Copiar um trecho com a referência, no menu do botão direito: o texto entre aspas, o nome do arquivo e a página, prontos para colar.
- Copiar uma região da página como imagem, com as anotações, e exportar o texto do documento para um arquivo.
- Links mostram para onde levam antes de abrir.
- O leitor de tela diz a página pedida, o documento em foco e o nome dos campos do formulário, com o atalho de cada item dos menus.
- A tecla `?` abre a lista de atalhos, e `Ctrl+Shift+N` liga e desliga a leitura noturna.
- Configurações, lista de atalhos e tela Sobre, com o diagnóstico para copiar quando algo dá errado.
- Voltar e avançar depois de um salto no documento, e os números de página do próprio documento.
- O instalador registra o Violeta entre os leitores de PDF do Windows sem tomar o lugar do que já é o padrão. Quem quiser torná-lo o padrão tem um botão nas Configurações.

### Mudou

- Um PDF de mais de 200 MB já não precisa chegar inteiro à tela para abrir. Conforme o arquivo, a primeira página aparece bem antes e a memória ocupada é menor.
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
- O campo preenchido não volta a mostrar o texto antigo quando se rola para longe e se volta.
- Quando vários arquivos não abrem, um aviso só conta todos, com o motivo de cada um. Os avisos ocupam menos da página, ficam o tempo de ler e se alcançam com F6.
- No alto contraste do Windows se veem o foco, o que está marcado, os pontos das abas e a borda das páginas, e o realce mantém a cor escolhida.
- Na aba apertada, o nome é cortado no meio, e se vê qual é o documento.
- O documento abre com a folga de cima da primeira página, que não fica mais encostada na barra.
- Ao sair da busca com o `Esc`, a ocorrência fica selecionada, e o leitor de tela e o `Tab` seguem dali.
- A barra lateral já não tem cantos redondos nem uma borda a mais, e o tipo de cada anexo se lê em letra maior.
- Links e itens do sumário que mandam imprimir, ir à última página ou abrir um anexo funcionam, e os que não dá para seguir dizem isso. O botão do meio do mouse abre os links de fora.

### Segurança

- Anexos que executam código, imagens de disco e documentos do Office com macro não são entregues ao Windows; os de risco pedem confirmação.
- A página que desenha o PDF só alcança o que usa, e não sai do Violeta.
- A leitura que o Violeta faz da estrutura, dos anexos e das assinaturas de um PDF tem um limite de trabalho, conforme o tamanho do arquivo, e ele diz quando parou antes do fim. O desenho das páginas não tem esse limite.
- O código que um formulário traz só alcança os campos dele, corre isolado e com limite de tempo e de memória, e nunca ao abrir o documento.

## [0.1.0] - 2026-11-06

A primeira versão: leitura de PDF em abas, busca, miniaturas e sumário, e os anexos do documento, para ver, salvar ou abrir.
