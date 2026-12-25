; O Violeta como leitor de PDF no registro do Windows, nos ganchos do instalador do Tauri.
;
; O `fileAssociations` da configuração não serve a um leitor de PDF: ele toma o `.pdf` de quem
; o abria, não põe o programa em Configurações > Aplicativos padrão e, reinstalado, "devolve" o
; `.pdf` a si mesmo ao sair. Aqui o Violeta só se oferece: o padrão do `.pdf` nunca é escrito, e
; quem o muda é a pessoa, no Windows.
;
; Tudo fica em SHCTX, que nesta instalação é o usuário atual (HKCU). As definições usadas aqui
; (PRODUCTNAME, BUNDLEID…) são do modelo do Tauri e vêm depois deste arquivo: por isso só
; aparecem dentro das macros.

; O nome da classe, na forma Programa.Componente.Versão que o Windows pede.
!define PDF_CLASS "VioletaPDF.Document.1"

; A classe que as primeiras versões registravam pelo `fileAssociations`, e o executável delas.
!define OLD_PDF_CLASS "Documento PDF"
!define OLD_MAINBINARYNAME "pdf-viewer"

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro RETURN_OLD_ASSOCIATION

  WriteRegStr SHCTX "Software\Classes\${PDF_CLASS}" "" "Documento PDF"
  ; O mesmo do atalho: é o que junta os documentos recentes ao ícone da barra de tarefas.
  WriteRegStr SHCTX "Software\Classes\${PDF_CLASS}" "AppUserModelID" "${BUNDLEID}"
  WriteRegStr SHCTX "Software\Classes\${PDF_CLASS}\DefaultIcon" "" "$\"$INSTDIR\documento.ico$\""
  WriteRegStr SHCTX "Software\Classes\${PDF_CLASS}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""

  ; "Abrir com", ao lado dos outros leitores.
  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "${PDF_CLASS}" ""

  ; Configurações > Aplicativos padrão.
  WriteRegStr SHCTX "${MANUPRODUCTKEY}\Capabilities" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}\Capabilities" "ApplicationDescription" "Leitor de PDF que abre também os anexos do documento"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}\Capabilities" "ApplicationIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}\Capabilities\FileAssociations" ".pdf" "${PDF_CLASS}"
  WriteRegStr SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}" "${MANUPRODUCTKEY}\Capabilities"

  ; O modelo só guarda o idioma quando há telas: depois de uma instalação em silêncio, a
  ; desinstalação abriria perguntando a língua, em inglês.
  WriteRegStr HKCU "${MANUPRODUCTKEY}" "Installer Language" $LANGUAGE

  !insertmacro UPDATEFILEASSOC
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Na atualização, o instalador que vem em seguida regravaria tudo.
  ${If} $UpdateMode <> 1
    DeleteRegValue SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}"
    DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "${PDF_CLASS}"
    ; As chaves que só existiam por causa do Violeta; com qualquer coisa de outro, ficam.
    DeleteRegKey /ifempty SHCTX "Software\Classes\.pdf\OpenWithProgids"
    DeleteRegKey /ifempty SHCTX "Software\Classes\.pdf"
    DeleteRegKey SHCTX "Software\Classes\${PDF_CLASS}"
    ; O modelo do Tauri só apaga esta chave com "Apagar os dados do programa" marcado, mas
    ; nela não há dado da pessoa: são a pasta da instalação e o registro acima.
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    !insertmacro UPDATEFILEASSOC
  ${EndIf}
!macroend

; Desfaz o que as primeiras versões puseram no `.pdf`: o padrão volta a ser o que elas
; guardaram, se guardaram algum. O valor com a cópia só existe onde uma delas foi instalada.
!macro RETURN_OLD_ASSOCIATION
  ClearErrors
  ReadRegStr $R0 SHCTX "Software\Classes\.pdf" "${OLD_PDF_CLASS}_backup"
  ${IfNot} ${Errors}
    ReadRegStr $R1 SHCTX "Software\Classes\.pdf" ""
    ${If} $R1 == ""
      ; A desinstalação delas grava um padrão vazio onde não havia nenhum.
      DeleteRegValue SHCTX "Software\Classes\.pdf" ""
    ${ElseIf} $R1 == "${OLD_PDF_CLASS}"
      ${If} $R0 == ""
      ${OrIf} $R0 == "${OLD_PDF_CLASS}"
        DeleteRegValue SHCTX "Software\Classes\.pdf" ""
      ${Else}
        WriteRegStr SHCTX "Software\Classes\.pdf" "" "$R0"
      ${EndIf}
    ${EndIf}
    DeleteRegValue SHCTX "Software\Classes\.pdf" "${OLD_PDF_CLASS}_backup"
  ${EndIf}
  ReadRegStr $R0 SHCTX "Software\Classes\${OLD_PDF_CLASS}\shell\open\command" ""
  ${If} $R0 == "$\"$INSTDIR\${OLD_MAINBINARYNAME}.exe$\" $\"%1$\""
    DeleteRegKey SHCTX "Software\Classes\${OLD_PDF_CLASS}"
  ${EndIf}
  ClearErrors
!macroend
