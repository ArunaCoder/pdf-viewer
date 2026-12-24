//! O instante em segundos, lido do certificado e escrito para a interface.

use std::fmt;

use crate::der::{Element, Malformed};

const UTC_TIME: u8 = 0x17;
const GENERALIZED_TIME: u8 = 0x18;
const DAY_SECONDS: i64 = 24 * 60 * 60;

/// Um instante, em segundos desde 1970 em UTC. `Display` o escreve em ISO 8601.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Moment(pub i64);

impl Moment {
    /// Uma data de certificado, na única forma que a RFC 5280 §4.1.2.5 permite: até o segundo e
    /// em UTC.
    pub(crate) fn read(element: Element<'_>) -> Result<Self, Malformed> {
        let digits = element.content.strip_suffix(b"Z").ok_or(Malformed)?;
        if !digits.iter().all(u8::is_ascii_digit) {
            return Err(Malformed);
        }
        let (century, rest) = match (element.tag, digits.len()) {
            (UTC_TIME, 12) => (None, digits),
            (GENERALIZED_TIME, 14) => {
                let (century, rest) = digits.split_at_checked(2).ok_or(Malformed)?;
                (Some(pair(century)), rest)
            }
            _ => return Err(Malformed),
        };
        let (pairs, _) = rest.as_chunks::<2>();
        let &[year, month, day, hour, minute, second] = pairs else {
            return Err(Malformed);
        };
        let year = pair(&year);
        let century = century.unwrap_or(if year < 50 { 20 } else { 19 });
        let [month, day, hour, minute, second] = [month, day, hour, minute, second].map(|digits| pair(&digits));
        let date = Date {
            year: century * 100 + year,
            month,
            day,
        };
        if date != Date::of(date.days()) || hour > 23 || minute > 59 || second > 59 {
            return Err(Malformed);
        }
        Ok(Self(date.days() * DAY_SECONDS + (hour * 60 + minute) * 60 + second))
    }
}

/// O número de dois algarismos.
fn pair(digits: &[u8]) -> i64 {
    digits
        .iter()
        .fold(0, |number, &digit| number * 10 + i64::from(digit.wrapping_sub(b'0')))
}

/// Um dia do calendário gregoriano. As contas começam o ano em março, para o dia bissexto cair
/// no fim (Howard Hinnant, `days_from_civil` e `civil_from_days`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Date {
    year: i64,
    month: i64,
    day: i64,
}

impl Date {
    /// Os dias desde 1970.
    const fn days(self) -> i64 {
        let year = if self.month <= 2 { self.year - 1 } else { self.year };
        let day_of_year = (153 * ((self.month + 9) % 12) + 2) / 5 + self.day - 1;
        let year_of_era = year.rem_euclid(400);
        let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
        year.div_euclid(400) * 146_097 + day_of_era - 719_468
    }

    const fn of(days: i64) -> Self {
        let days = days + 719_468;
        let day_of_era = days.rem_euclid(146_097);
        let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
        let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
        let shifted = (5 * day_of_year + 2) / 153;
        let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
        let year = year_of_era + days.div_euclid(146_097) * 400;
        Self {
            year: if month <= 2 { year + 1 } else { year },
            month,
            day: day_of_year - (153 * shifted + 2) / 5 + 1,
        }
    }
}

impl fmt::Display for Moment {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let date = Date::of(self.0.div_euclid(DAY_SECONDS));
        let seconds = self.0.rem_euclid(DAY_SECONDS);
        write!(
            f,
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
            date.year,
            date.month,
            date.day,
            seconds / 3_600,
            seconds / 60 % 60,
            seconds % 60
        )
    }
}

#[cfg(test)]
mod tests {
    use super::{GENERALIZED_TIME, Moment, UTC_TIME};
    use crate::der::{Malformed, Reader};

    fn read(tag: u8, text: &str) -> Result<Moment, Malformed> {
        let length = u8::try_from(text.len()).map_err(|_| Malformed)?;
        let bytes = [&[tag, length][..], text.as_bytes()].concat();
        Moment::read(Reader::new(&bytes).any()?)
    }

    #[test]
    fn both_forms_are_read_and_written_back() -> Result<(), Malformed> {
        for (tag, text, expected) in [
            (UTC_TIME, "700101000000Z", "1970-01-01T00:00:00Z"),
            (UTC_TIME, "260302131500Z", "2026-03-02T13:15:00Z"),
            (UTC_TIME, "491231235959Z", "2049-12-31T23:59:59Z"),
            (UTC_TIME, "500101000000Z", "1950-01-01T00:00:00Z"),
            (GENERALIZED_TIME, "20240229235959Z", "2024-02-29T23:59:59Z"),
            (GENERALIZED_TIME, "99991231235959Z", "9999-12-31T23:59:59Z"),
            (GENERALIZED_TIME, "00000101000000Z", "0000-01-01T00:00:00Z"),
        ] {
            assert_eq!(read(tag, text)?.to_string(), expected);
        }
        assert_eq!(read(UTC_TIME, "260302131500Z")?, Moment(1_772_457_300));
        Ok(())
    }

    #[test]
    fn what_is_not_a_date_is_refused() {
        for (tag, text) in [
            (UTC_TIME, "260302131500"),
            (UTC_TIME, "2603021315Z"),
            (UTC_TIME, "260302131500-0300"),
            (UTC_TIME, "20260302131500Z"),
            (GENERALIZED_TIME, "20260302131500.5Z"),
            (GENERALIZED_TIME, "20260230000000Z"),
            (GENERALIZED_TIME, "20261301000000Z"),
            (GENERALIZED_TIME, "20260001000000Z"),
            (GENERALIZED_TIME, "20260302240000Z"),
            (GENERALIZED_TIME, "2026030213150aZ"),
            (0x04, "260302131500Z"),
        ] {
            assert_eq!(read(tag, text), Err(Malformed), "{text}");
        }
    }
}
