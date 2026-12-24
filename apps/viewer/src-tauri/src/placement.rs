//! O tamanho e o lugar da janela, em `window.json` no diretório de configuração.
//!
//! Guardam-se os limites da janela **solta** e, à parte, se ela estava maximizada: quem a
//! restaura espera achá-la do tamanho que tinha. O sistema não conta esses limites depois que
//! ela maximiza, e por isso eles são acompanhados a cada mudança ([`Placement::observe`]).
//!
//! Na volta, o monitor em que ela estava pode não existir mais, ou ter outro tamanho:
//! [`fit`] a traz para dentro do que há.

use std::io;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::stored_json;

/// Um retângulo da área de trabalho, em pixels físicos.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// A janela em disco.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stored {
    #[serde(flatten)]
    pub bounds: Bounds,
    pub maximized: bool,
}

/// Como a janela está num instante.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seen {
    /// Solta, com os limites de fora, moldura incluída.
    Normal(Bounds),
    Maximized,
    /// Minimizada ou em tela cheia, que ninguém quer de volta na próxima vez.
    Passing,
}

/// O que se sabe da janela.
pub struct Placement {
    file: PathBuf,
    saved: Option<Stored>,
    bounds: Option<Bounds>,
    /// Os limites do último aviso. O sistema conta os novos limites um aviso antes de contar
    /// que a janela maximizou ou minimizou, e só o aviso seguinte diz se estes são de verdade.
    latest: Option<Bounds>,
    maximized: bool,
}

impl Placement {
    /// O lugar guardado em `file`. Não toca no disco.
    pub const fn new(file: PathBuf) -> Self {
        Self {
            file,
            saved: None,
            bounds: None,
            latest: None,
            maximized: false,
        }
    }

    /// Lê o lugar da última vez.
    pub fn load(&mut self) -> Option<Stored> {
        self.saved = stored_json::read(&self.file, |bytes| {
            serde_json::from_slice::<Stored>(bytes).map_err(|error| error.to_string())
        });
        self.bounds = self.saved.map(|saved| saved.bounds);
        self.maximized = self.saved.is_some_and(|saved| saved.maximized);
        self.saved
    }

    /// A janela mudou de tamanho ou de lugar.
    pub fn observe(&mut self, seen: Seen) {
        match seen {
            Seen::Normal(bounds) => {
                self.bounds = self.latest.or(self.bounds);
                self.latest = Some(bounds);
                self.maximized = false;
            }
            Seen::Maximized => {
                self.latest = None;
                self.maximized = true;
            }
            Seen::Passing => self.latest = None,
        }
    }

    /// Guarda o lugar para a próxima vez, se mudou.
    ///
    /// # Errors
    ///
    /// A falha de gravar.
    pub fn save(&mut self) -> io::Result<()> {
        let Some(bounds) = self.latest.or(self.bounds) else {
            return Ok(());
        };
        let current = Stored {
            bounds,
            maximized: self.maximized,
        };
        if self.saved == Some(current) {
            return Ok(());
        }
        stored_json::write(&self.file, &current)?;
        self.saved = Some(current);
        Ok(())
    }
}

/// Quanto da janela pode ficar fora da tela sem que ninguém note: no Windows a moldura tem uma
/// borda invisível, e a janela encostada na lateral passa um pouco dela.
const HIDDEN_FRAME: i64 = 16;

/// Os limites com que a janela cabe nas áreas de trabalho `areas`: os mesmos, se ela está à
/// vista por inteiro — num monitor só ou em vários —, ou os mais próximos dentro do monitor em
/// que mais se vê dela. O primeiro de `areas` serve à que não aparece em nenhum.
pub fn fit(window: Bounds, areas: &[Bounds]) -> Bounds {
    let edges = Edges::of(window);
    let core = Edges {
        left: edges.left + HIDDEN_FRAME,
        right: edges.right - HIDDEN_FRAME,
        bottom: edges.bottom - HIDDEN_FRAME,
        ..edges
    };
    let visible: i64 = areas.iter().map(|area| core.overlap(Edges::of(*area))).sum();
    if visible >= core.surface() {
        return window;
    }
    let mut home = None;
    let mut most = 0;
    for area in areas {
        let seen = edges.overlap(Edges::of(*area));
        if home.is_none() || seen > most {
            (home, most) = (Some(*area), seen);
        }
    }
    home.map_or(window, |area| moved_into(window, area))
}

fn moved_into(window: Bounds, area: Bounds) -> Bounds {
    let width = window.width.min(area.width);
    let height = window.height.min(area.height);
    Bounds {
        x: window
            .x
            .clamp(area.x, area.x.saturating_add_unsigned(area.width - width)),
        y: window
            .y
            .clamp(area.y, area.y.saturating_add_unsigned(area.height - height)),
        width,
        height,
    }
}

#[derive(Clone, Copy)]
struct Edges {
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
}

impl Edges {
    fn of(bounds: Bounds) -> Self {
        let (left, top) = (i64::from(bounds.x), i64::from(bounds.y));
        Self {
            left,
            top,
            right: left + i64::from(bounds.width),
            bottom: top + i64::from(bounds.height),
        }
    }

    fn surface(self) -> i64 {
        (self.right - self.left).max(0) * (self.bottom - self.top).max(0)
    }

    fn overlap(self, other: Self) -> i64 {
        Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
        .surface()
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::fs;

    use serde_json::{Value, json};

    use super::{Bounds, Placement, Seen, Stored, fit};

    type TestResult = Result<(), Box<dyn Error>>;

    const fn bounds(x: i32, y: i32, width: u32, height: u32) -> Bounds {
        Bounds { x, y, width, height }
    }

    /// Um monitor com a barra de tarefas embaixo, e outro à esquerda dele.
    const MAIN: Bounds = bounds(0, 0, 1920, 1032);
    const LEFT: Bounds = bounds(-1920, 0, 1920, 1032);

    #[test]
    fn the_window_that_is_in_view_does_not_move() {
        for window in [
            bounds(100, 80, 1200, 800),
            // Encostada em meia tela, com a borda invisível de fora.
            bounds(-7, 0, 974, 1039),
            // Atravessada nos dois monitores.
            bounds(-600, 100, 1400, 700),
        ] {
            assert_eq!(fit(window, &[MAIN, LEFT]), window, "{window:?}");
        }
    }

    #[test]
    fn the_window_of_a_monitor_that_left_comes_to_one_that_exists() {
        assert_eq!(
            fit(bounds(-1500, 200, 1200, 800), &[MAIN]),
            bounds(0, 200, 1200, 800),
            "do tamanho que tinha"
        );
        assert_eq!(
            fit(bounds(-1500, 3000, 1200, 800), &[MAIN, LEFT]),
            bounds(0, 232, 1200, 800),
            "fora de todos, vai para o principal"
        );
    }

    #[test]
    fn the_window_larger_than_the_screen_shrinks_to_it() {
        let small = bounds(0, 0, 1366, 728);
        assert_eq!(fit(bounds(200, 100, 1800, 1000), &[small]), small);
        assert_eq!(
            fit(bounds(1000, 100, 800, 600), &[small]),
            bounds(566, 100, 800, 600),
            "a que cabe só anda"
        );
        let window = bounds(5, 5, 10, 10);
        assert_eq!(fit(window, &[]), window, "sem saber dos monitores, não há o que fazer");
    }

    #[test]
    fn the_window_comes_back_maximized_over_the_size_it_had() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("window.json");
        let mut placement = Placement::new(file.clone());
        assert_eq!(placement.load(), None);
        let loose = bounds(100, 80, 1200, 800);
        placement.observe(Seen::Normal(loose));
        // Ao maximizar, os limites novos chegam antes de o sistema dizer que ela maximizou.
        placement.observe(Seen::Normal(bounds(-8, -8, 1936, 1048)));
        placement.observe(Seen::Maximized);
        placement.save()?;
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&file)?)?,
            json!({ "x": 100, "y": 80, "width": 1200, "height": 800, "maximized": true })
        );
        let stored = Stored {
            bounds: loose,
            maximized: true,
        };
        assert_eq!(Placement::new(file).load(), Some(stored));
        Ok(())
    }

    #[test]
    fn a_minimized_window_comes_back_as_it_was_before() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("window.json");
        let mut placement = Placement::new(file.clone());
        let loose = bounds(100, 80, 1200, 800);
        placement.observe(Seen::Normal(loose));
        placement.observe(Seen::Normal(bounds(-32000, -32000, 160, 28)));
        placement.observe(Seen::Passing);
        placement.save()?;
        let stored = Placement::new(file).load().ok_or("guardado")?;
        assert_eq!((stored.bounds, stored.maximized), (loose, false));
        Ok(())
    }

    #[test]
    fn a_window_that_never_moved_keeps_what_was_stored() -> TestResult {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("window.json");
        fs::write(&file, r#"{"x":1,"y":2,"width":3,"height":4,"maximized":false}"#)?;
        let mut placement = Placement::new(file.clone());
        placement.load();
        placement.observe(Seen::Maximized);
        placement.save()?;
        let stored = Placement::new(file).load().ok_or("guardado")?;
        assert_eq!((stored.bounds, stored.maximized), (bounds(1, 2, 3, 4), true));

        let empty = dir.path().join("outro.json");
        Placement::new(empty.clone()).save()?;
        assert!(!empty.exists(), "sem nada visto, não há o que guardar");
        Ok(())
    }
}
