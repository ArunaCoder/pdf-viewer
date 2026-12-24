//! As preferências do usuário, guardadas em `settings.json` no diretório de configuração.
//!
//! # Preferência nova
//!
//! 1. Um campo no grupo certo de [`Settings`] — ou um grupo novo — com o valor padrão no
//!    `Default`. O tipo é fechado: `bool`, enum ou um tipo que se valida ao ser lido.
//! 2. O mesmo campo em `Settings`, no `src/settings.ts`, e depois
//!    `REGENERATE=1 cargo test -p pdf-viewer generated_settings`, que leva o padrão ao webview.
//!    O `tsc` acusa o que faltar de um lado ou do outro.
//! 3. Uma linha em `src/settings-dialog.ts`, para a pessoa poder mudá-la.
//!
//! # O arquivo
//!
//! Guarda só o que a pessoa mudou, e por isso um padrão melhor numa versão nova chega a quem
//! nunca mexeu naquilo. Cada preferência é lida por si: a que esta versão não conhece, ou cujo
//! valor ela não aceita, fica no padrão e **continua no arquivo**, para a versão que a gravou.
//! É o que dispensa um número de versão, com uma regra: o nome de uma preferência não muda de
//! sentido; sentido novo é nome novo.

use std::path::{Path, PathBuf};

use serde::de::Error as _;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::stored_json;

/// As preferências, por grupo. A forma do JSON é a do fio: o webview as recebe assim.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub appearance: Appearance,
    pub reading: Reading,
    pub attachments: Attachments,
    pub forms: Forms,
    pub annotation: Annotation,
    pub privacy: Privacy,
    pub links: Links,
    pub updates: UpdatePreferences,
}

/// A aparência do app.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Appearance {
    pub theme: ThemeChoice,
    pub sidebar_width: SidebarWidth,
}

/// A largura da barra lateral, em pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16")]
pub struct SidebarWidth(u16);

impl SidebarWidth {
    const MIN: u16 = 200;
    const MAX: u16 = 420;
}

impl Default for SidebarWidth {
    fn default() -> Self {
        Self(248)
    }
}

/// A largura não cabe na faixa que a barra aceita.
#[derive(Debug, thiserror::Error)]
#[error("sidebar width {0} is not between {min} and {max}", min = SidebarWidth::MIN, max = SidebarWidth::MAX)]
pub struct WidthOutOfRange(u16);

impl TryFrom<u16> for SidebarWidth {
    type Error = WidthOutOfRange;

    fn try_from(width: u16) -> Result<Self, Self::Error> {
        if (Self::MIN..=Self::MAX).contains(&width) {
            Ok(Self(width))
        } else {
            Err(WidthOutOfRange(width))
        }
    }
}

/// O tema da interface.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThemeChoice {
    /// O que o sistema estiver usando.
    #[default]
    System,
    Light,
    Dark,
}

/// Como um documento é mostrado ao abrir.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reading {
    pub zoom: ZoomChoice,
    pub scroll_mode: ScrollMode,
    pub spread_mode: SpreadMode,
    /// Se o painel lateral nasce aberto, quando a janela tem largura para ele.
    pub sidebar: bool,
    /// Se as páginas nascem com as cores invertidas.
    pub night_mode: bool,
}

impl Default for Reading {
    fn default() -> Self {
        Self {
            zoom: ZoomChoice::default(),
            scroll_mode: ScrollMode::default(),
            spread_mode: SpreadMode::default(),
            sidebar: true,
            night_mode: false,
        }
    }
}

/// O zoom inicial, com os nomes que o pdf.js lhes dá.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ZoomChoice {
    #[default]
    Auto,
    PageWidth,
    PageFit,
    PageActual,
}

/// Como as páginas se sucedem.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScrollMode {
    #[default]
    Vertical,
    Horizontal,
    /// Lado a lado, quebrando a linha onde a janela acaba.
    Wrapped,
    /// Uma página por vez.
    Page,
}

/// Que páginas ficam à esquerda quando elas são mostradas aos pares.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpreadMode {
    /// Sem pares.
    #[default]
    None,
    Odd,
    Even,
}

/// Os anexos do documento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attachments {
    /// Se um aviso conta que o documento que abriu tem anexos.
    pub notice: bool,
}

impl Default for Attachments {
    fn default() -> Self {
        Self { notice: true }
    }
}

/// Os formulários preenchidos na tela.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Forms {
    /// Se fazem as contas que o PDF traz. Nasce ligado porque o código roda isolado, e um total
    /// que não se refaz vai errado para quem recebe o formulário.
    pub calculate: bool,
}

impl Default for Forms {
    fn default() -> Self {
        Self { calculate: true }
    }
}

/// Com que se anota: o que a pessoa escolheu por último em cada ferramenta.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Annotation {
    /// O nome que vai gravado nas anotações novas; vazio, nenhum. O do usuário do Windows não é
    /// usado: ele sairia do computador com o arquivo sem a pessoa saber.
    pub author: AuthorName,
    pub highlight_color: Color,
    pub highlight_size: Within<8, 24>,
    pub text_color: Color,
    /// O corpo da letra, em pontos.
    pub text_size: Within<8, 72>,
    pub drawing_color: Color,
    pub drawing_size: Within<1, 20>,
    /// Em por cento.
    pub drawing_opacity: Within<10, 100>,
}

impl Default for Annotation {
    fn default() -> Self {
        Self {
            author: AuthorName::default(),
            highlight_color: Color([0xff, 0xec, 0x5c]),
            highlight_size: Within(12),
            text_color: Color([0, 0, 0]),
            text_size: Within(14),
            drawing_color: Color([0xd4, 0x11, 0x11]),
            drawing_size: Within(3),
            drawing_opacity: Within(100),
        }
    }
}

/// O nome de quem anota: uma linha só, curta.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct AuthorName(String);

impl AuthorName {
    /// Em caracteres.
    const MAX: usize = 100;
}

impl TryFrom<String> for AuthorName {
    type Error = &'static str;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        if name.chars().count() > Self::MAX || name.chars().any(char::is_control) {
            return Err("the author name is too long or has control characters");
        }
        Ok(Self(name))
    }
}

impl From<AuthorName> for String {
    fn from(name: AuthorName) -> Self {
        name.0
    }
}

/// Uma cor, escrita `#rrggbb`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Color([u8; 3]);

impl TryFrom<String> for Color {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        const EXPECTED: &str = "the color is not #rrggbb";
        let digits = text
            .strip_prefix('#')
            .filter(|digits| digits.len() == 6)
            .ok_or(EXPECTED)?;
        if !digits.bytes().all(|digit| digit.is_ascii_hexdigit()) {
            return Err(EXPECTED);
        }
        let value = u32::from_str_radix(digits, 16).map_err(|_| EXPECTED)?;
        let [_, red, green, blue] = value.to_be_bytes();
        Ok(Self([red, green, blue]))
    }
}

impl From<Color> for String {
    fn from(Color([red, green, blue]): Color) -> Self {
        format!("#{red:02x}{green:02x}{blue:02x}")
    }
}

/// Um inteiro de `MIN` a `MAX`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct Within<const MIN: u8, const MAX: u8>(u8);

impl<const MIN: u8, const MAX: u8> TryFrom<u8> for Within<MIN, MAX> {
    type Error = String;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        if (MIN..=MAX).contains(&value) {
            Ok(Self(value))
        } else {
            Err(format!("{value} is not between {MIN} and {MAX}"))
        }
    }
}

impl<const MIN: u8, const MAX: u8> From<Within<MIN, MAX>> for u8 {
    fn from(value: Within<MIN, MAX>) -> Self {
        value.0
    }
}

/// O que o app guarda sobre a leitura (vide `memory.rs`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Privacy {
    /// Se guarda quais documentos foram abertos. Sem isto não há onde guardar o resto.
    pub remember_documents: bool,
    /// Se guarda como cada um foi deixado.
    pub resume_reading: bool,
    /// Se guarda as abas, e as reabre ao iniciar.
    pub restore_tabs: bool,
}

impl Privacy {
    pub const fn resumes_reading(&self) -> bool {
        self.remember_documents && self.resume_reading
    }

    pub const fn restores_tabs(&self) -> bool {
        self.remember_documents && self.restore_tabs
    }
}

impl Default for Privacy {
    fn default() -> Self {
        Self {
            remember_documents: true,
            resume_reading: true,
            restore_tabs: true,
        }
    }
}

/// Os links que saem do documento.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Links {
    /// Os sites que abrem sem perguntar, pelo nome exato (vide `links.rs`).
    pub trusted_sites: Vec<String>,
}

/// A atualização do app (vide `updates.rs`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdatePreferences {
    /// Se procura uma versão nova sem ninguém pedir.
    pub check: bool,
}

impl Default for UpdatePreferences {
    fn default() -> Self {
        Self { check: true }
    }
}

impl Settings {
    /// As preferências com `changes` por cima, na forma `{ grupo: { nome: valor } }`.
    ///
    /// # Errors
    ///
    /// Grupo ou nome que não existe, ou valor que a preferência não aceita: nada muda.
    fn with(&self, changes: &Map<String, Value>) -> Result<Self, serde_json::Error> {
        let mut value = serde_json::to_value(self)?;
        if let Value::Object(groups) = &mut value {
            merge(groups, changes);
        }
        serde_json::from_value(value)
    }

    /// O que `stored` tem de aproveitável sobre os valores padrão (vide o `//!` do módulo).
    fn from_stored(stored: &Map<String, Value>) -> Self {
        let mut settings = Self::default();
        for (group, preferences) in stored {
            for (name, value) in preferences.as_object().into_iter().flatten() {
                let change = Map::from_iter([(name.clone(), value.clone())]);
                match settings.with(&Map::from_iter([(group.clone(), change.into())])) {
                    Ok(next) => settings = next,
                    Err(error) => log::warn!("ignoring the stored setting {group}.{name}: {error}"),
                }
            }
        }
        settings
    }
}

/// Põe as preferências de `changes` em `groups`, sem tocar nas outras.
fn merge(groups: &mut Map<String, Value>, changes: &Map<String, Value>) {
    for (group, preferences) in changes {
        match (groups.get_mut(group), preferences) {
            (Some(Value::Object(current)), Value::Object(new)) => {
                current.extend(new.iter().map(|(name, value)| (name.clone(), value.clone())));
            }
            _ => {
                groups.insert(group.clone(), preferences.clone());
            }
        }
    }
}

/// Por que uma mudança não ficou.
#[derive(Debug, thiserror::Error)]
pub enum UpdateError {
    /// O pedido não é de uma preferência que existe, ou o valor não serve.
    #[error("invalid settings: {0}")]
    Invalid(#[from] serde_json::Error),
    /// A mudança vale nesta sessão, mas não foi para o disco.
    #[error("saving the settings: {0}")]
    NotSaved(std::io::Error),
}

/// As preferências e o arquivo onde elas moram.
pub struct SettingsFile {
    file: PathBuf,
    /// `None` até a primeira consulta: o processo que só entrega os argumentos à janela já
    /// aberta e sai não toca no arquivo dela.
    loaded: Option<Loaded>,
}

struct Loaded {
    /// O conteúdo do arquivo, com o que esta versão não reconhece.
    stored: Map<String, Value>,
    settings: Settings,
}

impl SettingsFile {
    /// As preferências guardadas em `file`.
    pub const fn new(file: PathBuf) -> Self {
        Self { file, loaded: None }
    }

    /// As preferências em vigor.
    pub fn current(&mut self) -> &Settings {
        &self.loaded().settings
    }

    /// Muda as preferências de `changes`, na forma `{ grupo: { nome: valor } }`, e grava. Quem
    /// pede é a página, que pode tirar um site dos que abrem sem perguntar, e não pôr um.
    ///
    /// # Errors
    ///
    /// [`UpdateError`]; com [`UpdateError::NotSaved`], a mudança vale até o app fechar.
    pub fn update(&mut self, changes: &Map<String, Value>) -> Result<(), UpdateError> {
        let current = self.current();
        let next = current.with(changes)?;
        let trusted = &current.links.trusted_sites;
        if next.links.trusted_sites.iter().any(|site| !trusted.contains(site)) {
            return Err(serde_json::Error::custom("only the user can trust a site").into());
        }
        self.apply(next, changes)
    }

    /// Passa a abrir os links de `site` sem perguntar.
    ///
    /// # Errors
    ///
    /// As de [`Self::update`].
    pub fn trust_site(&mut self, site: String) -> Result<(), UpdateError> {
        let mut sites = self.current().links.trusted_sites.clone();
        if !sites.contains(&site) {
            sites.push(site);
            sites.sort();
        }
        let links = Map::from_iter([("trustedSites".to_owned(), sites.into())]);
        let changes = Map::from_iter([("links".to_owned(), links.into())]);
        let next = self.current().with(&changes)?;
        self.apply(next, &changes)
    }

    fn apply(&mut self, next: Settings, changes: &Map<String, Value>) -> Result<(), UpdateError> {
        let loaded = self.loaded();
        loaded.settings = next;
        merge(&mut loaded.stored, changes);
        let stored = loaded.stored.clone();
        stored_json::write(&self.file, &stored).map_err(UpdateError::NotSaved)
    }

    fn loaded(&mut self) -> &mut Loaded {
        let file = &self.file;
        self.loaded.get_or_insert_with(|| {
            let stored = read(file);
            let settings = Settings::from_stored(&stored);
            Loaded { stored, settings }
        })
    }
}

fn read(file: &Path) -> Map<String, Value> {
    stored_json::read(file, |bytes| {
        serde_json::from_slice(bytes).map_err(|error| error.to_string())
    })
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use std::assert_matches;
    use std::error::Error;
    use std::fs;
    use std::path::Path;

    use serde_json::{Map, Value, json};

    use super::{Settings, SettingsFile, SidebarWidth, ThemeChoice, UpdateError, ZoomChoice};

    type TestResult = Result<(), Box<dyn Error>>;

    const GENERATED: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/settings-defaults.generated.ts");

    fn changes(value: Value) -> Result<Map<String, Value>, serde_json::Error> {
        serde_json::from_value(value)
    }

    #[test]
    fn a_change_is_kept_and_the_file_has_only_what_changed() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("config").join("settings.json");
        let mut settings = SettingsFile::new(file.clone());
        assert_eq!(settings.current(), &Settings::default(), "sem arquivo, o padrão");

        settings.update(&changes(json!({ "appearance": { "theme": "light" } }))?)?;
        settings.update(&changes(json!({ "reading": { "zoom": "page-width" } }))?)?;
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&file)?)?,
            json!({ "appearance": { "theme": "light" }, "reading": { "zoom": "page-width" } })
        );

        let mut again = SettingsFile::new(file);
        assert_eq!(again.current().appearance.theme, ThemeChoice::Light);
        assert_eq!(again.current().reading.zoom, ZoomChoice::PageWidth);
        assert!(again.current().reading.sidebar, "a vizinha continua no padrão");
        Ok(())
    }

    #[test]
    fn a_file_from_a_newer_version_is_read_as_far_as_it_goes_and_not_lost() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("settings.json");
        let newer = json!({
            "appearance": { "theme": "sepia", "density": "compact" },
            "reading": { "nightMode": true, "zoom": 3 },
            "future": { "x": 1 },
            "version": 9
        });
        fs::write(&file, newer.to_string())?;
        let mut settings = SettingsFile::new(file.clone());
        assert!(settings.current().reading.night_mode, "o que se entende vale");
        assert_eq!(settings.current().appearance.theme, ThemeChoice::System);
        assert_eq!(settings.current().reading.zoom, ZoomChoice::Auto);

        settings.update(&changes(json!({ "reading": { "sidebar": false } }))?)?;
        let mut expected = newer;
        expected["reading"]["sidebar"] = json!(false);
        assert_eq!(serde_json::from_slice::<Value>(&fs::read(&file)?)?, expected);
        Ok(())
    }

    #[test]
    fn a_corrupt_file_gives_the_defaults_and_is_kept_aside() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("settings.json");
        for corrupt in ["", "{\"appearance\":", "[1]"] {
            fs::write(&file, corrupt)?;
            let mut settings = SettingsFile::new(file.clone());
            assert_eq!(settings.current(), &Settings::default(), "{corrupt:?}");
            assert_eq!(fs::read_to_string(dir.path().join("settings.json.corrupt"))?, corrupt);
        }
        Ok(())
    }

    #[test]
    fn a_change_that_does_not_exist_is_refused_whole() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("settings.json");
        let mut settings = SettingsFile::new(file.clone());
        for refused in [
            json!({ "appearance": { "theme": "sepia" } }),
            json!({ "appearance": { "colour": "red" } }),
            json!({ "appearance": { "sidebarWidth": 199 } }),
            json!({ "appearance": { "sidebarWidth": 421 } }),
            json!({ "appearance": { "sidebarWidth": 300.5 } }),
            json!({ "future": {} }),
            json!({ "appearance": "light" }),
            json!({ "appearance": { "theme": "light" }, "reading": { "sidebar": 1 } }),
            json!({ "annotation": { "textColor": "red" } }),
            json!({ "annotation": { "textColor": "#+12345" } }),
            json!({ "annotation": { "textSize": 7 } }),
            json!({ "annotation": { "drawingOpacity": 101 } }),
            json!({ "annotation": { "author": "Ana\nSouza" } }),
            json!({ "annotation": { "author": "a".repeat(101) } }),
        ] {
            let result = settings.update(&changes(refused.clone())?);
            assert!(matches!(result, Err(UpdateError::Invalid(_))), "{refused}");
        }
        assert_eq!(settings.current(), &Settings::default());
        assert!(!file.exists());
        Ok(())
    }

    #[test]
    fn the_page_can_only_take_sites_off_the_trusted_list() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("settings.json");
        let mut settings = SettingsFile::new(file.clone());
        for site in ["b.gov.br", "a.gov.br", "b.gov.br"] {
            settings.trust_site(site.to_owned())?;
        }
        assert_eq!(settings.current().links.trusted_sites, ["a.gov.br", "b.gov.br"]);

        let refused = settings.update(&changes(json!({ "links": { "trustedSites": ["c.gov.br"] } }))?);
        assert_matches!(refused, Err(UpdateError::Invalid(_)));
        settings.update(&changes(json!({ "links": { "trustedSites": ["b.gov.br"] } }))?)?;
        assert_eq!(SettingsFile::new(file).current().links.trusted_sites, ["b.gov.br"]);
        Ok(())
    }

    #[test]
    fn a_change_that_cannot_be_saved_holds_until_the_app_closes() -> TestResult {
        let dir = tempfile::tempdir()?;
        // Uma pasta com o nome do arquivo: a troca não acontece.
        let file = dir.path().join("settings.json");
        fs::create_dir_all(file.join("ocupada"))?;
        let mut settings = SettingsFile::new(file);
        let result = settings.update(&changes(json!({ "appearance": { "theme": "dark" } }))?);
        assert!(matches!(result, Err(UpdateError::NotSaved(_))));
        assert_eq!(settings.current().appearance.theme, ThemeChoice::Dark);
        Ok(())
    }

    #[test]
    fn the_wire_form_of_the_settings() -> TestResult {
        let expected: Value = serde_json::from_str(
            r##"{"appearance":{"theme":"system","sidebarWidth":248},
                "reading":{"zoom":"auto","scrollMode":"vertical","spreadMode":"none","sidebar":true,"nightMode":false},
                "attachments":{"notice":true},
                "forms":{"calculate":true},
                "annotation":{"author":"","highlightColor":"#ffec5c","highlightSize":12,"textColor":"#000000","textSize":14,"drawingColor":"#d41111","drawingSize":3,"drawingOpacity":100},
                "privacy":{"rememberDocuments":true,"resumeReading":true,"restoreTabs":true},
                "links":{"trustedSites":[]},
                "updates":{"check":true}}"##,
        )?;
        assert_eq!(serde_json::to_value(Settings::default())?, expected);
        Ok(())
    }

    /// Os valores padrão, que o webview importa tipados: o campo que existir só de um lado não
    /// passa no `tsc`.
    #[test]
    fn generated_settings_match_the_defaults() -> TestResult {
        let expected = format!(
            "// Gerado por `settings::tests::generated_settings_match_the_defaults` (src-tauri/src/settings.rs).\n\
             // Não edite: rode `REGENERATE=1 cargo test -p pdf-viewer generated_settings` após mudar\n\
             // as preferências.\n\n\
             import type {{ Settings }} from \"./settings\";\n\n\
             export const DEFAULT_SETTINGS: Settings = {};\n\n\
             /** A faixa que a largura da barra lateral aceita, em pixels. */\n\
             export const SIDEBAR_WIDTH = {{ min: {}, max: {} }};\n",
            literal(&serde_json::to_value(Settings::default())?, 0),
            SidebarWidth::MIN,
            SidebarWidth::MAX,
        );
        let path = Path::new(GENERATED);
        if std::env::var_os("REGENERATE").is_some() {
            fs::write(path, &expected)?;
        }
        let actual = fs::read_to_string(path)?.replace("\r\n", "\n");
        assert_eq!(
            actual, expected,
            "os padrões do webview divergiram: rode com REGENERATE=1"
        );
        Ok(())
    }

    /// `value` como literal TypeScript, na forma que o Biome dá a ele.
    fn literal(value: &Value, depth: usize) -> String {
        let Value::Object(fields) = value else {
            return value.to_string();
        };
        let indent = "  ".repeat(depth);
        let fields: Vec<String> = fields
            .iter()
            .map(|(name, value)| format!("{indent}  {name}: {},\n", literal(value, depth + 1)))
            .collect();
        format!("{{\n{}{indent}}}", fields.concat())
    }
}
