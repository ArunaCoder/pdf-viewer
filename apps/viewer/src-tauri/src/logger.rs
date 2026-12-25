//! O log do app: arquivo com rotação no diretório de log, mais o console no
//! desenvolvimento, e o panic registrado antes de o processo morrer.
//!
//! Nenhuma linha leva nome nem caminho de documento ou de anexo — eles aparecem pelo id da
//! sessão: o arquivo é o que se manda a quem dá suporte, e não pode contar o que a pessoa lê.

use std::panic::PanicHookInfo;
use std::path::PathBuf;

use log::LevelFilter;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager as _, Runtime};
use tauri_plugin_log::{Builder, RotationStrategy, Target, TargetKind, TimezoneStrategy};

use crate::about;
use crate::failure::{self, Failure};

const FILE_STEM: &str = "viewer";

/// O teto de cada arquivo de log antes da rotação.
const MAX_FILE_BYTES: u128 = 2 * 1024 * 1024;

/// Quantos arquivos rotacionados ficam; com o ativo, o log ocupa no máximo ~8 MB.
const KEPT_ROTATED_FILES: usize = 3;

/// O plugin de log: avisos das dependências, informação do app.
#[must_use]
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    let mut targets = vec![Target::new(TargetKind::LogDir {
        file_name: Some(FILE_STEM.to_owned()),
    })];
    if cfg!(debug_assertions) {
        targets.push(Target::new(TargetKind::Stdout));
    }
    Builder::new()
        .clear_targets()
        .targets(targets)
        .level(LevelFilter::Warn)
        .level_for(env!("CARGO_CRATE_NAME"), LevelFilter::Info)
        .level_for(tauri_plugin_log::WEBVIEW_TARGET, LevelFilter::Info)
        .max_file_size(MAX_FILE_BYTES)
        .rotation_strategy(RotationStrategy::KeepSome(KEPT_ROTATED_FILES))
        // A hora em que a pessoa diz que viu a falha é a do relógio dela.
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .build()
}

/// O arquivo em que o log está sendo escrito.
///
/// # Errors
///
/// O sistema não disse onde fica a pasta do perfil.
pub fn file<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<PathBuf> {
    Ok(app.path().app_log_dir()?.join(FILE_STEM).with_extension("log"))
}

/// A primeira linha de cada execução: as versões, que são o que o suporte pergunta primeiro.
pub fn log_versions<R: Runtime>(app: &AppHandle<R>) {
    log::info!(
        "violeta-pdf {}, {}, webview2 {}",
        app.package_info().version,
        about::system_version(),
        tauri::webview_version().unwrap_or_else(|error| format!("unknown ({error})")),
    );
}

/// Registra o panic no log, mantendo o gancho padrão — que escreve no console — depois. O da
/// thread da janela encerra o app, e a pessoa é avisada; o de uma tarefa vira erro do
/// comando que a pediu.
pub fn log_panics() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info: &PanicHookInfo<'_>| {
        let location = info.location().map_or_else(String::new, |at| {
            format!(" at {}:{}", source_file(at.file()), at.line())
        });
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .map(|text| (*text).to_owned())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_default();
        log::error!("panic{location}: {payload}");
        default_hook(info);
        if std::thread::current().name() == Some("main") {
            failure::show(Failure::Crash);
        }
    }));
}

/// O arquivo do código sem a pasta da máquina que montou o app: ficam a crate e a versão dela.
fn source_file(path: &str) -> String {
    let path = path.replace('\\', "/");
    match path
        .split_once("/registry/src/")
        .and_then(|(_, rest)| rest.split_once('/'))
    {
        Some((_, file)) => file.to_owned(),
        None => path,
    }
}

#[cfg(test)]
mod tests {
    use super::source_file;

    #[test]
    fn a_panic_names_the_crate_and_not_the_build_machine() {
        for (path, expected) in [
            (
                r"C:\Users\ana\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\tao-0.34.5\src\window.rs",
                "tao-0.34.5/src/window.rs",
            ),
            (
                r"apps\viewer\src-tauri\src\state.rs",
                "apps/viewer/src-tauri/src/state.rs",
            ),
        ] {
            assert_eq!(source_file(path), expected);
        }
    }
}
