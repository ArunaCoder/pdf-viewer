# Os textos que o pdf.js mostra na página, em português (sintaxe Fluent).
#
# Só os que o código dele usa: a barra de ferramentas do pdf.js não existe neste app. Um teste
# confere a lista a cada versão do pacote (`src/l10n.test.ts`).

## Página

pdfjs-page-landmark =
    .aria-label = Página { $page }

## Comentários e anexos marcados na página

pdfjs-text-annotation-type =
    .alt =
        { $type ->
            [Check] Marca de conferido
            [Comment] Comentário
            [Help] Ajuda
            [Insert] Inserção de texto
            [Key] Observação importante
            [NewParagraph] Novo parágrafo
            [Note] Nota
            [Paragraph] Parágrafo
           *[other] Anotação
        }
pdfjs-annotation-date-time-string = { DATETIME($dateObj, dateStyle: "short", timeStyle: "short") }
pdfjs-show-comment-button =
    .title = Mostrar comentário
pdfjs-comment-floating-button =
    .title = Comentar
    .aria-label = Comentar
pdfjs-comment-floating-button-label = Comentar
pdfjs-editor-add-comment-button =
    .title = Adicionar comentário

## Edição sobre a página

pdfjs-highlight-floating-button1 =
    .title = Realçar
    .aria-label = Realçar
pdfjs-highlight-floating-button-label = Realçar
pdfjs-free-text2 =
    .aria-label = Editor de texto
    .default-content = Comece a digitar…
pdfjs-editor-highlight-editor =
    .aria-label = Realce
pdfjs-editor-ink-editor =
    .aria-label = Desenho
pdfjs-editor-stamp-editor =
    .aria-label = Imagem
pdfjs-editor-signature-editor1 =
    .aria-description = Assinatura: { $description }
pdfjs-editor-highlight-added-alert = Realce adicionado
pdfjs-editor-freetext-added-alert = Texto adicionado
pdfjs-editor-ink-added-alert = Desenho adicionado
pdfjs-editor-stamp-added-alert = Imagem adicionada
pdfjs-editor-signature-added-alert = Assinatura adicionada
pdfjs-editor-remove-highlight-button =
    .title = Remover realce
pdfjs-editor-remove-freetext-button =
    .title = Remover texto
pdfjs-editor-remove-ink-button =
    .title = Remover desenho
pdfjs-editor-remove-stamp-button =
    .title = Remover imagem
pdfjs-editor-remove-signature-button =
    .title = Remover assinatura

## Cores

pdfjs-editor-color-picker-free-text-input =
    .title = Mudar a cor do texto
pdfjs-editor-color-picker-ink-input =
    .title = Mudar a cor do desenho
pdfjs-editor-colorpicker-button =
    .title = Mudar a cor
pdfjs-editor-colorpicker-dropdown =
    .aria-label = Cores
pdfjs-editor-colorpicker-yellow =
    .title = Amarelo
pdfjs-editor-colorpicker-green =
    .title = Verde
pdfjs-editor-colorpicker-blue =
    .title = Azul
pdfjs-editor-colorpicker-pink =
    .title = Rosa
pdfjs-editor-colorpicker-red =
    .title = Vermelho

## Alças de redimensionar

pdfjs-editor-resizer-top-left =
    .aria-label = Canto superior esquerdo: redimensionar
pdfjs-editor-resizer-top-middle =
    .aria-label = Meio da borda superior: redimensionar
pdfjs-editor-resizer-top-right =
    .aria-label = Canto superior direito: redimensionar
pdfjs-editor-resizer-middle-right =
    .aria-label = Meio da borda direita: redimensionar
pdfjs-editor-resizer-bottom-right =
    .aria-label = Canto inferior direito: redimensionar
pdfjs-editor-resizer-bottom-middle =
    .aria-label = Meio da borda inferior: redimensionar
pdfjs-editor-resizer-bottom-left =
    .aria-label = Canto inferior esquerdo: redimensionar
pdfjs-editor-resizer-middle-left =
    .aria-label = Meio da borda esquerda: redimensionar

## Descrição de imagem

pdfjs-editor-alt-text-button =
    .aria-label = Descrição da imagem
pdfjs-editor-alt-text-button-label = Descrição da imagem
pdfjs-editor-alt-text-edit-button =
    .aria-label = Editar a descrição da imagem
pdfjs-editor-alt-text-decorative-tooltip = Marcada como decorativa
pdfjs-editor-new-alt-text-added-button =
    .aria-label = Descrição adicionada
pdfjs-editor-new-alt-text-added-button-label = Descrição adicionada
pdfjs-editor-new-alt-text-missing-button =
    .aria-label = Falta a descrição
pdfjs-editor-new-alt-text-missing-button-label = Falta a descrição
pdfjs-editor-new-alt-text-to-review-button =
    .aria-label = Revisar a descrição
pdfjs-editor-new-alt-text-to-review-button-label = Revisar a descrição
pdfjs-editor-new-alt-text-generated-alt-text-with-disclaimer = Criada automaticamente: { $generatedAltText }
