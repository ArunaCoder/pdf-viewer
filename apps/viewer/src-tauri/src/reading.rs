//! Como a pessoa deixou um documento: onde estava lendo e como o via.
//!
//! O webview manda e recebe isto, e o Rust só o guarda. Os tipos são fechados, para o arquivo
//! nunca ter mais do que uma posição de leitura; se a página ainda existe, quem confere é o
//! webview, que tem o documento aberto.

use serde::{Deserialize, Serialize};

use crate::settings::{ScrollMode, SpreadMode};

/// O ponto de leitura e o modo de exibição de um documento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingView {
    /// A página no alto da tela, a partir de 1.
    pub page: u32,
    /// O canto visível dessa página, em pontos do PDF.
    pub left: i32,
    pub top: i32,
    pub zoom: ZoomValue,
    pub rotation: Rotation,
    pub scroll_mode: ScrollMode,
    pub spread_mode: SpreadMode,
    pub sidebar: bool,
    /// Se o painel de anexos estava aberto. A posição guardada antes de isto existir não o diz,
    /// e nem por isso se perde.
    #[serde(default)]
    pub drawer: bool,
}

/// O zoom como o pdf.js o escreve: um ajuste (`page-width`) ou uma escala (`1.25`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ZoomValue(String);

impl ZoomValue {
    const FITS: [&str; 4] = ["auto", "page-width", "page-fit", "page-actual"];
    /// Os limites de zoom do visualizador.
    const SCALES: std::ops::RangeInclusive<f64> = 0.1..=25.0;
}

impl TryFrom<String> for ZoomValue {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let scale = || value.parse().is_ok_and(|scale| Self::SCALES.contains(&scale));
        if Self::FITS.contains(&value.as_str()) || scale() {
            Ok(Self(value))
        } else {
            Err("not a zoom value")
        }
    }
}

impl From<ZoomValue> for String {
    fn from(zoom: ZoomValue) -> Self {
        zoom.0
    }
}

/// Quanto as páginas estão giradas, em graus.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub struct Rotation(u16);

impl TryFrom<u16> for Rotation {
    type Error = &'static str;

    fn try_from(degrees: u16) -> Result<Self, Self::Error> {
        if matches!(degrees, 0 | 90 | 180 | 270) {
            Ok(Self(degrees))
        } else {
            Err("not a quarter turn")
        }
    }
}

impl From<Rotation> for u16 {
    fn from(rotation: Rotation) -> Self {
        rotation.0
    }
}

#[cfg(test)]
pub mod tests {
    use std::error::Error;

    use serde_json::{Value, json};

    use super::ReadingView;

    /// A forma do fio, com a página dada.
    pub fn view_json(page: u32) -> Value {
        json!({
            "page": page, "left": -10, "top": 640, "zoom": "1.25", "rotation": 90,
            "scrollMode": "vertical", "spreadMode": "odd", "sidebar": false, "drawer": true
        })
    }

    pub fn view_at(page: u32) -> Result<ReadingView, serde_json::Error> {
        serde_json::from_value(view_json(page))
    }

    #[test]
    fn the_view_wire_form() -> Result<(), Box<dyn Error>> {
        assert_eq!(serde_json::to_value(view_at(3)?)?, view_json(3));
        Ok(())
    }

    #[test]
    fn a_view_saved_before_the_drawer_existed_is_kept() -> Result<(), Box<dyn Error>> {
        let mut old = view_json(3);
        if let Some(fields) = old.as_object_mut() {
            fields.remove("drawer");
        }
        let mut closed = view_at(3)?;
        closed.drawer = false;
        assert_eq!(serde_json::from_value::<ReadingView>(old)?, closed);
        Ok(())
    }

    #[test]
    fn only_what_the_viewer_can_show_is_accepted() {
        for (field, value) in [
            ("page", json!(-1)),
            ("zoom", json!("enorme")),
            ("zoom", json!("900")),
            ("zoom", json!("NaN")),
            ("rotation", json!(45)),
            ("scrollMode", json!("diagonal")),
        ] {
            let mut view = view_json(1);
            view[field] = value.clone();
            assert!(
                serde_json::from_value::<ReadingView>(view).is_err(),
                "{field}: {value} não é um valor"
            );
        }
    }
}
