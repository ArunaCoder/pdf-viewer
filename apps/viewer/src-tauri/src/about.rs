//! O que o app sabe da versão dele e da máquina: o que a tela Sobre mostra e quem dá suporte
//! precisa saber.

/// O sistema em que o app está rodando, com a versão.
#[cfg(windows)]
pub fn system() -> String {
    let version = windows_version::OsVersion::current();
    windows_name(version.major, version.build, windows_version::revision())
}

/// O sistema em que o app está rodando.
#[cfg(not(windows))]
pub fn system() -> String {
    std::env::consts::OS.to_owned()
}

/// O mesmo na forma do log, com o número que o próprio Windows se dá.
#[cfg(windows)]
pub fn system_version() -> String {
    let version = windows_version::OsVersion::current();
    format!(
        "windows {}.{}.{}.{}",
        version.major,
        version.minor,
        version.build,
        windows_version::revision()
    )
}

/// O mesmo na forma do log.
#[cfg(not(windows))]
pub fn system_version() -> String {
    std::env::consts::OS.to_owned()
}

/// O nome que a pessoa conhece: o Windows 11 ainda se declara 10, e o que os separa é a
/// compilação.
#[cfg_attr(not(windows), cfg(test))]
fn windows_name(major: u32, build: u32, revision: u32) -> String {
    const FIRST_WINDOWS_11: u32 = 22_000;
    let name = if major == 10 && build >= FIRST_WINDOWS_11 {
        11
    } else {
        major
    };
    format!("Windows {name} (compilação {build}.{revision})")
}

#[cfg(test)]
mod tests {
    use super::{system, windows_name};

    #[test]
    fn windows_11_is_told_apart_by_the_build() {
        assert_eq!(windows_name(10, 19_045, 5247), "Windows 10 (compilação 19045.5247)");
        assert_eq!(windows_name(10, 26_100, 2605), "Windows 11 (compilação 26100.2605)");
        assert!(!system().is_empty());
    }
}
