//! As datas do PDF (`D:AAAAMMDDHHmmSSOHH'mm'`, PDF 32000-1 §7.9.4).
//!
//! Só o ano é obrigatório; cada campo seguinte é opcional, mas só na ordem — o mês sem o
//! dia vale, o dia sem o mês não. A forma ISO 8601 (`2024-03-09T14:05:00-03:00`), que muito
//! produtor grava no lugar da do PDF, também se lê.
//!
//! A leitura é estrita nos valores (mês 13 ou 30 de fevereiro não são datas) e tolerante no
//! fuso, que muito produtor escreve torto: um fuso ilegível descarta só o fuso, nunca a
//! data. O texto que sobra depois do dia sem ser hora nem fuso, porém, diz que a forma é
//! outra, e aí não há data: mostrar uma inventada é pior que não mostrar nenhuma.

use std::fmt;

/// Uma data do PDF, com o fuso quando o produtor o declarou.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PdfDate {
    year: u16,
    month: u8,
    day: u8,
    hour: u8,
    minute: u8,
    second: u8,
    /// Deslocamento em minutos em relação a UTC; `None` quando o PDF não o declara.
    offset_minutes: Option<i16>,
}

impl PdfDate {
    /// Lê uma data do PDF; `None` se o texto não for uma.
    ///
    /// O prefixo `D:` é opcional, como a especificação recomenda aceitar.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        let body = text.strip_prefix("D:").unwrap_or(text).trim_start();
        let mut cursor = Cursor { rest: body.as_bytes() };

        let year = cursor.digits(4)?;
        let (month, day) = match cursor.dashed_month_and_day() {
            Some(month_and_day) => month_and_day,
            // `2024-03` tanto pode ser março quanto o ano com o fuso: não se adivinha.
            None if !cursor.rest.is_empty() && !cursor.starts_with_digit() => return None,
            None => (cursor.optional_digits(2, 1)?, cursor.optional_digits(2, 1)?),
        };
        cursor.skip_before_digit(b"Tt ");
        let has_time = cursor.starts_with_digit();
        let hour = cursor.optional_digits(2, 0)?;
        cursor.skip_before_digit(b":");
        let minute = cursor.optional_digits(2, 0)?;
        cursor.skip_before_digit(b":");
        let second = cursor.optional_digits(2, 0)?;
        cursor.skip_fraction();
        let has_leftover = !cursor.rest.is_empty();
        let offset_minutes = cursor.offset();
        if has_leftover && offset_minutes.is_none() && !has_time {
            return None;
        }
        let date = Self {
            year: u16::try_from(year).ok()?,
            month: u8::try_from(month).ok()?,
            day: u8::try_from(day).ok()?,
            hour: u8::try_from(hour).ok()?,
            minute: u8::try_from(minute).ok()?,
            // O segundo intercalar existe no relógio e não na maioria das bibliotecas de
            // data, a do webview entre elas.
            second: u8::try_from(if second == 60 { 59 } else { second }).ok()?,
            offset_minutes,
        };
        date.is_valid().then_some(date)
    }

    /// A data em ISO 8601 (`2024-03-09T14:05:00-03:00`); sem sufixo de fuso quando o PDF
    /// não o declara, porque inventar `Z` mudaria o instante.
    #[must_use]
    pub fn to_iso8601(&self) -> String {
        self.to_string()
    }

    /// O instante, em segundos desde 1970 em UTC. A data sem fuso vale como se fosse UTC, o que
    /// erra por no máximo catorze horas.
    #[must_use]
    pub fn unix_seconds(&self) -> i64 {
        // Os dias do calendário gregoriano, com o ano começando em março para o dia bissexto
        // cair no fim (Howard Hinnant, `days_from_civil`).
        let month = i64::from(self.month);
        let year = i64::from(self.year) - i64::from(month <= 2);
        let era = year.div_euclid(400);
        let year_of_era = year.rem_euclid(400);
        let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + i64::from(self.day) - 1;
        let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
        let days = era * 146_097 + day_of_era - 719_468;
        let minutes = (days * 24 + i64::from(self.hour)) * 60 + i64::from(self.minute);
        (minutes - i64::from(self.offset_minutes.unwrap_or(0))) * 60 + i64::from(self.second)
    }

    /// O ano, o mês e o dia, como o PDF os declara.
    #[must_use]
    pub const fn date(&self) -> (u16, u8, u8) {
        (self.year, self.month, self.day)
    }

    /// A hora, o minuto e o segundo, como o PDF os declara.
    #[must_use]
    pub const fn time(&self) -> (u8, u8, u8) {
        (self.hour, self.minute, self.second)
    }

    /// Quantos minutos o fuso está à frente de UTC; `None` quando o PDF não o declara.
    #[must_use]
    pub const fn offset_minutes(&self) -> Option<i16> {
        self.offset_minutes
    }

    fn is_valid(&self) -> bool {
        (1..=12).contains(&self.month)
            && (1..=days_in_month(self.year, self.month)).contains(&self.day)
            && self.hour <= 23
            && self.minute <= 59
            && self.second <= 59
    }
}

impl fmt::Display for PdfDate {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
            self.year, self.month, self.day, self.hour, self.minute, self.second
        )?;
        match self.offset_minutes {
            None => Ok(()),
            Some(0) => f.write_str("Z"),
            Some(offset) => {
                let sign = if offset < 0 { '-' } else { '+' };
                let offset = offset.unsigned_abs();
                write!(f, "{sign}{:02}:{:02}", offset / 60, offset % 60)
            }
        }
    }
}

const fn days_in_month(year: u16, month: u8) -> u8 {
    match month {
        2 if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// O que falta ler da data, consumido da esquerda para a direita.
struct Cursor<'a> {
    rest: &'a [u8],
}

impl Cursor<'_> {
    /// Exatamente `count` dígitos decimais.
    fn digits(&mut self, count: usize) -> Option<u32> {
        let (head, tail) = self.rest.split_at_checked(count)?;
        let value = head.iter().try_fold(0_u32, |acc, &byte| {
            byte.is_ascii_digit().then(|| acc * 10 + u32::from(byte - b'0'))
        })?;
        self.rest = tail;
        Some(value)
    }

    /// `count` dígitos, ou `default` se o texto acabou ou o próximo byte não é dígito (o
    /// começo do fuso). Dígitos pela metade não são campo: são data quebrada.
    fn optional_digits(&mut self, count: usize, default: u32) -> Option<u32> {
        match self.rest.first() {
            Some(byte) if byte.is_ascii_digit() => self.digits(count),
            _ => Some(default),
        }
    }

    /// O mês e o dia da forma ISO (`-MM-DD`). Sem os dois, o cursor não anda.
    fn dashed_month_and_day(&mut self) -> Option<(u32, u32)> {
        let mut ahead = Cursor { rest: self.rest };
        let month = ahead.skip_byte(b"-").then(|| ahead.digits(2))??;
        let day = ahead.skip_byte(b"-").then(|| ahead.digits(2))??;
        self.rest = ahead.rest;
        Some((month, day))
    }

    /// O fuso `Z`, `+HH'mm'` ou `-HH'mm'`, com o separador (`'` ou `:`) e os minutos
    /// opcionais.
    fn offset(&mut self) -> Option<i16> {
        self.rest = self.rest.trim_ascii_start();
        let (&sign, rest) = self.rest.split_first()?;
        self.rest = rest;
        let negative = match sign {
            b'Z' | b'z' => return Some(0),
            b'+' => false,
            b'-' => true,
            _ => return None,
        };
        let hours = self.digits(2)?;
        self.skip_byte(b"':");
        let minutes = self.optional_digits(2, 0)?;
        if hours > 23 || minutes > 59 {
            return None;
        }
        let total = i16::try_from(hours * 60 + minutes).ok()?;
        Some(if negative { -total } else { total })
    }

    fn starts_with_digit(&self) -> bool {
        self.rest.first().is_some_and(u8::is_ascii_digit)
    }

    /// Consome o próximo byte se ele for um de `accepted`; diz se consumiu.
    fn skip_byte(&mut self, accepted: &[u8]) -> bool {
        match self.rest.split_first() {
            Some((byte, rest)) if accepted.contains(byte) => {
                self.rest = rest;
                true
            }
            _ => false,
        }
    }

    /// Consome um separador só quando um dígito vem depois dele.
    fn skip_before_digit(&mut self, accepted: &[u8]) {
        if let [separator, next, ..] = self.rest
            && accepted.contains(separator)
            && next.is_ascii_digit()
        {
            self.skip_byte(accepted);
        }
    }

    /// A fração de segundo (`.123`), que a data do PDF não guarda.
    fn skip_fraction(&mut self) {
        if self.skip_byte(b".,") {
            while self.starts_with_digit() {
                self.skip_byte(b"0123456789");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::PdfDate;

    fn iso(text: &str) -> Option<String> {
        PdfDate::parse(text).map(|date| date.to_iso8601())
    }

    #[test]
    fn the_full_form_keeps_the_offset() {
        assert_eq!(
            iso("D:20240309140500-03'00'").as_deref(),
            Some("2024-03-09T14:05:00-03:00")
        );
        assert_eq!(
            iso("D:20240309140500+05'30").as_deref(),
            Some("2024-03-09T14:05:00+05:30")
        );
        assert_eq!(iso("D:20240309140500Z").as_deref(), Some("2024-03-09T14:05:00Z"));
        assert_eq!(iso("D:20240309140500Z00'00'").as_deref(), Some("2024-03-09T14:05:00Z"));
    }

    #[test]
    fn each_part_is_the_declared_one() {
        let parts = |text| PdfDate::parse(text).map(|date| (date.date(), date.time(), date.offset_minutes()));
        assert_eq!(
            parts("D:20240309140500-03'30'"),
            Some(((2024, 3, 9), (14, 5, 0), Some(-210)))
        );
        assert_eq!(parts("D:20240309"), Some(((2024, 3, 9), (0, 0, 0), None)));
    }

    #[test]
    fn the_instant_counts_the_offset_and_the_leap_days() {
        let seconds = |text| PdfDate::parse(text).map(|date| date.unix_seconds());
        assert_eq!(seconds("D:19700101000000Z"), Some(0));
        assert_eq!(seconds("D:20000301000000Z"), Some(951_868_800));
        assert_eq!(seconds("D:20240229235959Z"), Some(1_709_251_199));
        assert_eq!(seconds("D:20260302101500-03'00'"), Some(1_772_457_300));
        assert_eq!(
            seconds("D:20260302131500"),
            Some(1_772_457_300),
            "sem fuso, vale como UTC"
        );
        assert_eq!(seconds("D:19691231235959Z"), Some(-1));
    }

    #[test]
    fn the_trailing_fields_are_optional_in_order() {
        assert_eq!(iso("D:2024").as_deref(), Some("2024-01-01T00:00:00"));
        assert_eq!(iso("D:202403").as_deref(), Some("2024-03-01T00:00:00"));
        assert_eq!(
            iso("20240309").as_deref(),
            Some("2024-03-09T00:00:00"),
            "o `D:` é opcional"
        );
    }

    #[test]
    fn impossible_values_are_not_dates() {
        for text in [
            "D:20241301",
            "D:20230229",
            "D:20240230",
            "D:2024030924",
            "D:abcd",
            "D:202",
            "D:2024031",
        ] {
            assert_eq!(iso(text), None, "{text} não é data");
        }
        assert_eq!(
            iso("D:20240229").as_deref(),
            Some("2024-02-29T00:00:00"),
            "2024 é bissexto"
        );
    }

    #[test]
    fn the_iso_form_is_read_as_written() {
        for (text, expected) in [
            ("2024-03-09T14:05:00-03:00", "2024-03-09T14:05:00-03:00"),
            ("D:2024-03-09T14:05:00Z", "2024-03-09T14:05:00Z"),
            ("D:2024-03-09 14:05:00", "2024-03-09T14:05:00"),
            ("2024-03-09T14:05:07.123456+05:30", "2024-03-09T14:05:07+05:30"),
            ("2024-03-09 14:05 -0300", "2024-03-09T14:05:00-03:00"),
            ("2024-03-09", "2024-03-09T00:00:00"),
            ("D: 20240309140500", "2024-03-09T14:05:00"),
            ("D:20240309 140500-03:00", "2024-03-09T14:05:00-03:00"),
        ] {
            assert_eq!(iso(text).as_deref(), Some(expected), "{text}");
        }
    }

    #[test]
    fn text_in_another_form_is_not_a_date() {
        for text in [
            "2024/03/09",
            "2024-03",
            "D:2024 março",
            "2024-3-9",
            "20240309 (sábado)",
            "2024-03-09Tarde",
        ] {
            assert_eq!(iso(text), None, "{text} não vira 1º de janeiro");
        }
    }

    #[test]
    fn the_leap_second_is_the_last_one_of_the_minute() {
        assert_eq!(iso("D:20161231235960Z").as_deref(), Some("2016-12-31T23:59:59Z"));
        assert_eq!(iso("D:20161231235961Z"), None);
    }

    #[test]
    fn an_unreadable_offset_drops_only_the_offset() {
        assert_eq!(iso("D:20240309140500-3'00'").as_deref(), Some("2024-03-09T14:05:00"));
        assert_eq!(iso("D:20240309140500 garbage").as_deref(), Some("2024-03-09T14:05:00"));
    }
}
