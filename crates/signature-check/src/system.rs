//! O sistema em que o app roda. Só o Windows confere; noutro, a resposta é que não há como.

use std::time::Instant;

use crate::algorithm::Scheme;
use crate::platform::{Chain, ChainRequest, Message, Platform, Unavailable};

/// O Windows: a conta pela CNG e a cadeia pelo motor de certificados dele, os dois por `WinRT`.
#[derive(Debug, Default)]
pub struct System {
    #[cfg(windows)]
    inner: crate::windows::Windows,
}

#[cfg(windows)]
impl Platform for System {
    fn verifies(
        &self,
        scheme: Scheme,
        key: &[u8],
        message: Message<'_>,
        signature: &[u8],
    ) -> Result<bool, Unavailable> {
        self.inner.verifies(scheme, key, message, signature)
    }

    fn chain(&self, request: ChainRequest<'_>) -> Result<Chain, Unavailable> {
        self.inner.chain(request)
    }

    fn refuses(&self, certificates: &[Vec<u8>], deadline: Instant) -> Result<bool, Unavailable> {
        self.inner.refuses(certificates, deadline)
    }
}

#[cfg(not(windows))]
impl Platform for System {
    fn verifies(&self, _: Scheme, _: &[u8], _: Message<'_>, _: &[u8]) -> Result<bool, Unavailable> {
        Err(Unavailable::Failed("not on Windows".to_owned()))
    }

    fn chain(&self, _: ChainRequest<'_>) -> Result<Chain, Unavailable> {
        Err(Unavailable::Failed("not on Windows".to_owned()))
    }

    fn refuses(&self, _: &[Vec<u8>], _: Instant) -> Result<bool, Unavailable> {
        Err(Unavailable::Failed("not on Windows".to_owned()))
    }
}
