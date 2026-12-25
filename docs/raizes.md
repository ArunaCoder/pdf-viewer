# Como atualizar as raízes da ICP-Brasil e do gov.br

O Violeta traz em `crates/signature-check/roots/` os certificados com que reconhece a assinatura brasileira que o Windows não conhece. Eles vêm com o programa: nada é instalado no computador nem buscado na rede. **Uma raiz errada aqui faria uma assinatura falsa parecer verdadeira**, e por isso cada uma só entra depois de conferida em duas fontes.

| Arquivo | O que é | Vence em |
| --- | --- | --- |
| `icp-brasil-v5.cer` | Raiz da ICP-Brasil | 02/03/2029 |
| `icp-brasil-v12.cer` | Raiz da ICP-Brasil | 22/10/2037 |
| `gov-br-v1.cer` | Raiz da assinatura do gov.br | 10/06/2033 |
| `gov-br-v1-intermediate.cer`, `gov-br-v1-final.cer` | Emissores do gov.br: só ajudam a chegar à raiz, porque a assinatura dele não os traz | 09/06/2033 |

## Quando olhar

A cada versão nova do app, veja a [lista de raízes do ITI](https://www.gov.br/iti/pt-br/assuntos/repositorio/repositorio-ac-raiz) e a [página do gov.br sobre os certificados dele](https://www.gov.br/governodigital/pt-br/identidade/assinatura-eletronica/saiba-como-importar-os-certificados-do-gov-br-no-adobe-acrobat-reader). Entra a raiz que for **vigente**, servir para **assinar documentos** e usar um **método que o app confere** (RSA, ou ECDSA nas curvas P-256, P-384 e P-521).

Em 24/12/2026 ficaram de fora, entre as da ICP-Brasil:

- **v10**, só para sites, e **v11**, só para programas.
- **v4, v6, v7 e v13**: usam métodos que o app não confere.
- **v3, v8 e v9**, revogadas, e **v1 e v2**, vencidas. A assinatura antiga que depende da v2 aparece com o conteúdo conferido, o certificado vencido e o emissor não reconhecido. Com a raiz, ela também não apareceria como válida: todos os certificados dessa cadeia já venceram.

## Como pôr uma raiz nova

1. Baixe o certificado do ITI, por `https`, e calcule a impressão digital: `openssl x509 -in raiz.crt -noout -fingerprint -sha256`.
2. Confira a impressão, por `https`, em **duas fontes de autores diferentes**. Para a ICP-Brasil: o relatório WebTrust da AC Raiz, que o ITI publica em [Extratos de Auditoria](https://www.gov.br/iti/pt-br/assuntos/comite-gestor/extratos-de-auditoria), e a lista de raízes da Microsoft ou os pacotes do Demoiselle Signer, do Serpro, no Maven Central. **Se uma das duas faltar, a raiz não entra.**
3. Grave-a em DER na pasta: `openssl x509 -in raiz.crt -outform DER -out crates/signature-check/roots/icp-brasil-vN.cer`.
4. Acrescente-a ao `src/anchors.rs` e, com o nome, a impressão, as fontes e a data, ao `src/tests/roots.rs`. O teste reprova a raiz que não bate com a impressão ou usa método fraco. No Windows, outro teste refaz com a conta dele a assinatura de cada uma.
5. Atualize a tabela acima e o `CHANGELOG.md`.

A raiz que **vence** deixa de confirmar sozinha, e sai da pasta na versão seguinte. A que o ITI **revogar** precisa sair na hora, numa versão nova, porque o app não consulta revogação.
