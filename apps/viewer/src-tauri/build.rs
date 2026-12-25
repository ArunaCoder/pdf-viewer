//! Build do app: o contexto do Tauri e o manifesto de comandos.

use tauri_build::{AppManifest, Attributes};

/// Os comandos do app, pelo nome com que o webview os chama — o manifesto que faz do ACL do
/// Tauri a lista mínima de comandos.
///
/// Sem manifesto, todo comando registrado responde a qualquer janela. Com ele, o
/// `tauri-build` gera um `allow-<comando>` por nome, e a janela só alcança o que a
/// capability dela concede (`capabilities/default.json`). Quem confere que esta lista, o
/// registro e a capability dizem os mesmos nomes é o teste
/// `ipc::tests::every_command_is_in_the_manifest_and_the_capability`.
const COMMANDS: &[&str] = &[
    "pick_documents",
    "start_session",
    "recent_documents",
    "recent_state",
    "open_recent",
    "remove_recent",
    "clear_recent",
    "document_bytes",
    "document_range",
    "document_shown",
    "remember_view",
    "set_tabs",
    "restore_tabs",
    "close_document",
    "reopen_closed_tab",
    "file_on_disk",
    "reload_document",
    "save_document_copy",
    "show_in_folder",
    "show_saved",
    "open_external_link",
    "list_attachments",
    "attachment_bytes",
    "attachment_document_preview",
    "verify_attachment",
    "open_attachment_as_document",
    "save_attachment",
    "save_attachments",
    "save_attachment_report",
    "stop_attachment_report",
    "open_attachment_externally",
    "searchable_bytes",
    "searchable_document",
    "pick_image",
    "list_bookmarks",
    "set_bookmarks",
    "count_bookmarks",
    "save_document",
    "save_edited_copy",
    "set_unsaved",
    "acknowledge_close",
    "close_window",
    "list_signatures",
    "verify_signatures",
    "pick_files_to_join",
    "chosen_file_bytes",
    "save_new_file",
    "open_new_file",
    "export_text",
    "update_settings",
    "open_default_apps",
    "about",
    "recent_log",
    "show_log_folder",
    "check_update",
    "tabs_after_update",
    "download_update",
    "install_update",
];

fn main() -> Result<(), Box<dyn std::error::Error>> {
    tauri_build::try_build(Attributes::new().app_manifest(AppManifest::new().commands(COMMANDS)))?;
    Ok(())
}
