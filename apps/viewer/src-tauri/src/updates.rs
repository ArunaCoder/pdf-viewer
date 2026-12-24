//! A atualização do app: a única vez em que ele usa a rede por conta própria.
//!
//! Só existe no Windows e com a chave pública em `plugins.updater.pubkey`, no
//! `tauri.conf.json`: é com ela que se confere que o instalador é de quem publica o Violeta.
//! Sem ela nada aqui fala com ninguém, e a página não mostra a opção.
//!
//! São três passos, cada um a pedido da página: procurar, baixar — que já confere a assinatura
//! — e instalar. O último encerra o processo sem passar pela saída comum do Tauri, e por isso o
//! que ela faz é feito aqui antes.

use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Config, Manager as _, Runtime};

use crate::error::{IpcError, IpcErrorCode};
use crate::fs_ops;
use crate::ipc::dto::UpdateDto;
use crate::session::StoredTabs;
use crate::state::AppState;
use crate::stored_json;

/// De quanto em quanto tempo se procura sem ninguém pedir.
const INTERVAL: Duration = Duration::from_hours(24);

/// Quanto das notas da versão se mostra. Elas chegam sem assinatura: só o instalador tem uma.
const MAX_NOTES: usize = 40;
const MAX_NOTE_CHARS: usize = 300;

/// O que o app guarda sobre as atualizações.
pub struct Updates {
    is_available: bool,
    /// Quando se procurou pela última vez.
    last_check: PathBuf,
    /// As abas de quem fechou para se atualizar.
    tabs: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct LastCheck {
    /// Em segundos desde 1970.
    checked_at: u64,
}

impl Updates {
    /// Com os arquivos em `config_dir`. Não toca no disco.
    pub fn new(config_dir: &Path, is_available: bool) -> Self {
        Self {
            is_available,
            last_check: config_dir.join("updates.json"),
            tabs: config_dir.join("update-tabs.json"),
        }
    }

    /// Se este app tem como se atualizar.
    pub const fn is_available(&self) -> bool {
        self.is_available
    }

    fn is_due(&self, now: SystemTime) -> bool {
        let last: Option<LastCheck> = stored_json::read(&self.last_check, |bytes| {
            serde_json::from_slice(bytes).map_err(|error| error.to_string())
        });
        // A data no futuro é de um relógio que estava errado, e não adia nada.
        last.and_then(|last| seconds(now).checked_sub(last.checked_at))
            .is_none_or(|elapsed| elapsed >= INTERVAL.as_secs())
    }

    fn checked(&self, now: SystemTime) -> io::Result<()> {
        let checked_at = seconds(now);
        stored_json::write(&self.last_check, &LastCheck { checked_at })
    }

    /// Guarda as abas para a volta.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn keep_tabs(&self, tabs: &StoredTabs) -> io::Result<()> {
        stored_json::write(&self.tabs, tabs)
    }

    /// As abas de quem fechou para se atualizar, que voltam uma vez só.
    pub fn take_tabs(&self) -> Option<StoredTabs> {
        let tabs = stored_json::read(&self.tabs, |bytes| {
            serde_json::from_slice(bytes).map_err(|error| error.to_string())
        });
        if let Err(error) = self.forget_tabs() {
            log::warn!("could not erase the tabs kept for the update: {error}");
        }
        tabs
    }

    /// Esquece as abas guardadas para a volta.
    ///
    /// # Errors
    ///
    /// A falha de apagar o arquivo.
    pub fn forget_tabs(&self) -> io::Result<()> {
        stored_json::erase(&self.tabs)
    }
}

fn seconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_secs())
}

/// Se o app montado com `config` tem como se atualizar (vide o `//!` do módulo).
pub fn is_available(config: &Config) -> bool {
    cfg!(windows) && has_key(config.plugins.0.get("updater"))
}

fn has_key(updater: Option<&Value>) -> bool {
    updater
        .and_then(|updater| updater.get("pubkey"))
        .and_then(Value::as_str)
        .is_some_and(|key| !key.trim().is_empty())
}

/// Prepara o que os três passos usam, se houver atualização neste app.
///
/// # Errors
///
/// A configuração que o plugin não aceita.
pub fn set_up<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if app.state::<AppState>().updates.is_available() {
        system::set_up(app)?;
    }
    Ok(())
}

/// Procura uma versão mais nova. A procura `automatic`, que ninguém pediu, só acontece se a
/// preferência deixa e a última já faz um dia; `None` também é a resposta dela quando não é hora.
///
/// # Errors
///
/// Este app não se atualiza, ou a falha de falar com quem publica as versões.
pub fn check<R: Runtime>(app: &AppHandle<R>, automatic: bool) -> Result<Option<UpdateDto>, IpcError> {
    let state = app.state::<AppState>();
    let updates = &state.updates;
    if !updates.is_available() {
        return Err(IpcError::internal("this build has no updates"));
    }
    let now = SystemTime::now();
    if automatic && !(state.current_settings()?.updates.check && updates.is_due(now)) {
        return Ok(None);
    }
    let leaving = app.clone();
    let found =
        system::check(app, move || leave(&leaving)).map_err(|error| failure(IpcErrorCode::UpdateCheckFailed, error))?;
    if let Err(error) = updates.checked(now) {
        log::warn!("could not record the update check: {error}");
    }
    Ok(found.map(|Release { version, body }| UpdateDto {
        version,
        notes: notes(&body),
    }))
}

/// Baixa o instalador da versão que [`check`] encontrou e confere a assinatura dele.
///
/// # Errors
///
/// Não há versão encontrada, a falha de baixar ou a assinatura que não confere.
pub fn download<R: Runtime>(app: &AppHandle<R>) -> Result<(), IpcError> {
    system::download(app).map_err(|error| failure(IpcErrorCode::UpdateDownloadFailed, error))
}

/// Instala a versão baixada: fecha o app, que o instalador abre de novo ao terminar. Só volta
/// se não deu para instalar, e o app segue como estava.
///
/// # Errors
///
/// Por que não deu.
pub fn install<R: Runtime>(app: &AppHandle<R>) -> Result<(), IpcError> {
    let installed = system::install(app);
    app.state::<AppState>().stay_open();
    installed.map_err(|error| failure(IpcErrorCode::UpdateInstallFailed, error))
}

/// O que a saída comum do app faz, com as abas guardadas para a volta. O instalador já está no
/// disco e começa em seguida.
fn leave<R: Runtime>(app: &AppHandle<R>) {
    app.state::<AppState>().leave_for_update();
    fs_ops::discard_unfinished();
    app.cleanup_before_exit();
}

fn failure(code: IpcErrorCode, error: String) -> IpcError {
    let error = IpcError::new(code, error);
    log::warn!("the update stopped: {error}");
    error
}

/// Uma versão publicada, com o que quem a publicou escreveu dela.
struct Release {
    version: String,
    body: String,
}

/// As notas de uma versão, uma por linha.
fn notes(body: &str) -> Vec<String> {
    body.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(MAX_NOTES)
        .map(|line| line.chars().take(MAX_NOTE_CHARS).collect())
        .collect()
}

#[cfg(windows)]
mod system {
    use std::sync::{Mutex, PoisonError};
    use std::time::Duration;

    use tauri::async_runtime::block_on;
    use tauri::{AppHandle, Manager as _, Runtime};
    use tauri_plugin_updater::{Update, UpdaterExt as _};

    use super::Release;

    const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
    /// O instalador tem poucos megabytes; isto é para a conexão muito lenta.
    const DOWNLOAD_TIMEOUT: Duration = Duration::from_mins(15);

    /// A versão encontrada e, depois de baixado e conferido, o instalador dela.
    #[derive(Default)]
    struct Found(Mutex<Option<(Update, Vec<u8>)>>);

    impl Found {
        fn get(&self) -> Result<(Update, Vec<u8>), String> {
            self.0
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone()
                .ok_or_else(|| "no update was found".to_owned())
        }

        fn set(&self, found: Option<(Update, Vec<u8>)>) {
            *self.0.lock().unwrap_or_else(PoisonError::into_inner) = found;
        }
    }

    pub fn set_up<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
        app.manage(Found::default());
        app.plugin(tauri_plugin_updater::Builder::new().build())
    }

    /// `leave` é chamado antes de o processo encerrar para instalar o que se encontrou.
    pub fn check<R: Runtime>(
        app: &AppHandle<R>,
        leave: impl Fn() + Send + Sync + 'static,
    ) -> Result<Option<Release>, String> {
        let updater = app
            .updater_builder()
            .timeout(CHECK_TIMEOUT)
            // O reinício do plugin repete os argumentos desta partida, e abriria de novo o
            // arquivo de um duplo clique já fechado. O `/R` só abre o app.
            .restart_after_install(false)
            .installer_args(["/R"])
            .on_before_exit(leave)
            .build()
            .map_err(|error| error.to_string())?;
        let found = block_on(updater.check()).map_err(|error| error.to_string())?;
        let release = found.as_ref().map(|update| Release {
            version: update.version.clone(),
            body: update.body.clone().unwrap_or_default(),
        });
        app.state::<Found>().set(found.map(|mut update| {
            update.timeout = Some(DOWNLOAD_TIMEOUT);
            (update, Vec::new())
        }));
        Ok(release)
    }

    pub fn download<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
        let found = app.state::<Found>();
        let (update, _) = found.get()?;
        let installer = block_on(update.download(|_, _| (), || ())).map_err(|error| error.to_string())?;
        found.set(Some((update, installer)));
        Ok(())
    }

    pub fn install<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
        let (update, installer) = app.state::<Found>().get()?;
        update.install(installer).map_err(|error| error.to_string())
    }
}

/// Fora do Windows não há instalador, e [`is_available`] já diz que não.
#[cfg(not(windows))]
mod system {
    use tauri::{AppHandle, Runtime};

    use super::Release;

    const UNAVAILABLE: &str = "updates only exist on Windows";

    pub fn set_up<R: Runtime>(_app: &AppHandle<R>) -> tauri::Result<()> {
        Err(std::io::Error::other(UNAVAILABLE).into())
    }

    pub fn check<R: Runtime>(
        _app: &AppHandle<R>,
        _leave: impl Fn() + Send + Sync + 'static,
    ) -> Result<Option<Release>, String> {
        Err(UNAVAILABLE.to_owned())
    }

    pub fn download<R: Runtime>(_app: &AppHandle<R>) -> Result<(), String> {
        Err(UNAVAILABLE.to_owned())
    }

    pub fn install<R: Runtime>(_app: &AppHandle<R>) -> Result<(), String> {
        Err(UNAVAILABLE.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;
    use std::time::{Duration, SystemTime};

    use base64::Engine as _;
    use base64::prelude::BASE64_STANDARD;
    use serde_json::{Value, json};

    use super::{INTERVAL, MAX_NOTE_CHARS, MAX_NOTES, Updates, has_key, notes};

    type TestResult = Result<(), Box<dyn Error>>;

    fn updater_config() -> Result<Value, Box<dyn Error>> {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json"))?;
        Ok(config["plugins"]["updater"].clone())
    }

    #[test]
    fn without_a_public_key_there_are_no_updates() {
        assert!(!has_key(None));
        for config in [json!({}), json!({ "pubkey": "" }), json!({ "pubkey": "  " })] {
            assert!(!has_key(Some(&config)), "{config}");
        }
        assert!(has_key(Some(&json!({ "pubkey": "chave" }))));
    }

    /// O arquivo é público: trocar as duas chaves de lugar entregaria a que assina.
    #[test]
    fn the_configured_key_is_empty_or_a_public_one() -> TestResult {
        let config = updater_config()?;
        let key = config["pubkey"].as_str().ok_or("pubkey")?;
        if !key.is_empty() {
            let decoded = String::from_utf8(BASE64_STANDARD.decode(key)?)?;
            assert!(
                decoded.starts_with("untrusted comment: minisign public key"),
                "o que está em `pubkey` não é a chave pública"
            );
        }
        Ok(())
    }

    #[test]
    fn updates_come_only_from_the_releases_page_and_carry_a_signed_version() -> TestResult {
        assert_eq!(
            updater_config()?.as_object().map(|config| {
                let mut config = config.clone();
                config.remove("pubkey");
                Value::from(config)
            }),
            Some(json!({
                "endpoints": ["https://github.com/ArunaCoder/pdf-viewer/releases/latest/download/latest.json"],
                "requireSignedVersion": true,
            })),
            "nem outro endereço, nem opção que afrouxe a conferência"
        );
        Ok(())
    }

    #[test]
    fn the_automatic_check_happens_at_most_once_a_day() -> TestResult {
        let dir = tempfile::tempdir()?;
        let updates = Updates::new(dir.path(), true);
        let now = SystemTime::now();
        assert!(updates.is_due(now), "nunca se procurou");
        updates.checked(now)?;
        assert!(!updates.is_due(now + INTERVAL - Duration::from_secs(1)));
        assert!(updates.is_due(now + INTERVAL));
        assert!(
            updates.is_due(now - Duration::from_mins(1)),
            "o relógio voltou: a data guardada não vale"
        );
        fs::write(dir.path().join("updates.json"), "{")?;
        assert!(updates.is_due(now), "o arquivo estragado não adia nada");
        Ok(())
    }

    #[test]
    fn the_notes_are_lines_of_limited_size() {
        assert_eq!(notes(""), Vec::<String>::new());
        assert_eq!(notes("Novo\r\n\n  - Impressão.  \n"), ["Novo", "- Impressão."]);
        let long = format!("{}\n", "ã".repeat(1000)).repeat(1000);
        let kept = notes(&long);
        assert_eq!(kept.len(), MAX_NOTES);
        assert!(kept.iter().all(|line| line.chars().count() == MAX_NOTE_CHARS));
    }
}
