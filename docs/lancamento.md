# Como lançar uma versão

Está tudo preparado para publicar o Violeta PDF na página de versões do GitHub, com atualização automática. Falta o que só o dono do repositório pode fazer, porque envolve senha, chave ou dinheiro. Os passos 1 e 2 se fazem uma vez; o 3, a cada versão; o 4, só se um dia houver certificado.

## 1. Criar a chave da atualização (uma vez)

A chave é o que prova ao programa instalado que a versão nova é mesmo sua. São duas partes: a **privada**, que assina e é segredo, e a **pública**, que só confere e pode ser vista por qualquer um.

A 0.2.0 saiu **sem a chave**, e por isso não se atualiza sozinha: quem a instalou precisa instalar à mão a primeira versão que tiver a chave. Dali em diante, as atualizações chegam sozinhas. Quanto antes a chave existir, menos computadores passam por isso.

1. No seu computador, na pasta do projeto, rode o que segue. O `npm install` vem antes porque é ele que traz o `tauri` do projeto; sem isso, o `npx` buscaria na internet um pacote que tem o mesmo nome e não é ele:

   ```bash
   cd apps/viewer
   npm install
   npx tauri signer generate -w "$HOME/violeta.key"
   ```

2. Ele pede uma senha. Invente uma forte e guarde-a no seu gerenciador de senhas.
3. Aparecem dois arquivos na sua pasta de usuário: `violeta.key` (a privada) e `violeta.key.pub` (a pública).
4. Guarde o `violeta.key` em **dois lugares seus**, como o gerenciador de senhas e um pendrive. **Se ela se perder, quem já tem o programa nunca mais recebe atualização**, e precisa instalar a versão seguinte à mão. Se outra pessoa a pegar, junto com a senha, pode fazer versões falsas passarem por suas.
5. Mande ao assistente só o conteúdo do `violeta.key.pub` e peça: "ligue a atualização automática com esta chave pública e conte isso no README e nas novidades". Ela vai em `plugins.updater.pubkey`, no `apps/viewer/src-tauri/tauri.conf.json`.

**Nunca** cole o `violeta.key` nem a senha numa conversa, num e-mail ou num arquivo do projeto.

## 2. Guardar os segredos no GitHub (uma vez)

1. Na página do repositório: **Settings**, **Environments**, **New environment**. O nome é `release`.
2. Marque **Required reviewers** e escolha você mesmo: assim, nada é montado sem o seu clique.
3. Em **Environment secrets**, clique em **Add environment secret** e crie estes dois:

   | Nome | Valor |
   |---|---|
   | `TAURI_SIGNING_PRIVATE_KEY` | todo o conteúdo do arquivo `violeta.key` |
   | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | a senha que você inventou |

Com a chave pública na configuração e sem o segredo, ou o contrário, o lançamento para e diz o que falta.

## 3. Lançar uma versão

1. Peça ao assistente: "prepare a versão 0.3.0", com o número que for o próximo. Ele muda o número no `Cargo.toml`, passa as novidades do `CHANGELOG.md` para a versão, com a data, e leva isso para a `main`.
2. Peça: "crie a etiqueta `v0.3.0`". É ela que dispara a montagem.
3. Em **Actions**, abra a execução de `release` e aprove-a, se você marcou a revisão no passo 2. Ela demora, e desiste sozinha em duas horas: roda todos os testes, monta o instalador, instala e desinstala num Windows limpo e assina.
4. Em **Releases** aparece um **rascunho**, que só você vê. Baixe o instalador, instale no seu computador e veja se está tudo certo.
5. Se estiver, abra o rascunho, clique no lápis e em **Publish release**. Só então a versão fica pública. Quem já usa o Violeta recebe o aviso ao abrir o programa, que procura versões novas uma vez por dia.

Desistiu? Apague o rascunho e a etiqueta. Depois de publicada, uma versão com defeito não se troca: lança-se a seguinte.

Na primeira vez que houver duas versões com a chave, vale conferir a atualização de ponta a ponta: instale a mais antiga, abra uns documentos, publique a nova e aceite o aviso. O programa deve fechar, voltar na versão nova e trazer as abas, se "Lembrar os documentos abertos" estiver ligado nas Configurações.

## 4. O certificado do Windows (quando quiser comprar)

Sem ele, o Windows mostra "O Windows protegeu o computador" a quem baixa o instalador; a pessoa precisa clicar em **Mais informações** e **Executar assim mesmo**. É só um aviso, e a atualização automática funciona sem certificado, porque a chave do passo 1 é outra coisa.

Se um dia for comprar, procure um certificado de **assinatura de código** do tipo OV, com a **chave guardada na nuvem**. Custa de US$ 150 a 300 por ano, pela estimativa da Microsoft em novembro de 2026. Mesmo com ele, o aviso ainda pode aparecer até o programa ser conhecido. Pergunte antes de pagar **como a chave é entregue**:

- **Na nuvem**: é o que se vende hoje para este caso. Mostre a documentação da empresa ao assistente e peça: "ligue a assinatura do `release.yml` a este serviço". Mudam os três passos que o segredo `WINDOWS_CERTIFICATE` liga: "Certificado", que prepara a assinatura; "Montar", que a aplica; e "Conferir a assinatura do Windows", que tem de continuar valendo.
- **Pendrive (token USB)**: não serve, porque a montagem acontece nos computadores do GitHub.
- **Arquivo `.pfx`**: quase não existe mais, mas já funciona sem mexer em nada. Crie no ambiente `release` os segredos `WINDOWS_CERTIFICATE`, com o arquivo convertido para texto, e `WINDOWS_CERTIFICATE_PASSWORD`, com a senha dele. Para converter, no PowerShell:

  ```powershell
  [Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\certificado.pfx")) | Set-Clipboard
  ```
