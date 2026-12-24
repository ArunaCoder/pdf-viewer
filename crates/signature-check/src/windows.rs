//! A conferência pelas APIs do Windows (`Windows.Security.Cryptography`), que funcionam em app
//! de área de trabalho.
//!
//! # Sem rede
//!
//! O padrão do Windows, ao montar uma cadeia, é baixar o que falta: o certificado do emissor
//! (AIA), a lista de revogação e a raiz que ainda não está no computador. Os três ficam
//! desligados em [`Windows::chain`]. `NetworkRetrievalEnabled` em falso limita o motor ao que
//! ele já tem — a documentação da `CertGetCertificateChain` lista, para essa opção, as raízes de
//! terceiros, as listas de confiança e os emissores —, e a revogação não é consultada. É por
//! isso que a tela diz que ela não foi verificada.

use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Instant;

use windows::Foundation::DateTime;
use windows::Security::Cryptography::Certificates::{Certificate, ChainBuildingParameters, ChainValidationResult};
use windows::Security::Cryptography::Core::{
    AsymmetricAlgorithmNames, AsymmetricKeyAlgorithmProvider, CryptographicEngine, CryptographicPublicKeyBlobType,
};
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Storage::Streams::IBuffer;
use windows::core::{Array, Error, HSTRING, Result as WindowsResult};
use windows_collections::IIterable;

use crate::algorithm::{Curve, Digest, Scheme};
use crate::moment::Moment;
use crate::platform::{Chain, ChainRequest, ChainStatus, Message, Platform, Roots, Unavailable};

/// De 1601, onde o Windows começa a contar, até 1970, em segundos.
const SECONDS_FROM_1601: i64 = 11_644_473_600;

/// Quantas unidades do relógio do Windows cabem num segundo.
const TICKS_PER_SECOND: i64 = 10_000_000;

/// O Windows deste computador.
#[derive(Debug, Default)]
pub struct Windows {
    /// As únicas raízes a aceitar, no lugar das do computador. É o que deixa um teste ter a
    /// própria raiz sem instalá-la.
    #[cfg(test)]
    pub roots: Vec<Vec<u8>>,
    /// Se a rede fica ligada, para o teste saber que desligá-la faz diferença.
    #[cfg(test)]
    pub is_online: bool,
}

impl Platform for Windows {
    fn verifies(
        &self,
        scheme: Scheme,
        key: &[u8],
        message: Message<'_>,
        signature: &[u8],
    ) -> Result<bool, Unavailable> {
        let provider = AsymmetricKeyAlgorithmProvider::OpenAlgorithm(&algorithm_name(scheme)?)?;
        let key = provider
            .ImportPublicKeyWithBlobType(&buffer(key)?, CryptographicPublicKeyBlobType::X509SubjectPublicKeyInfo)?;
        let signature = buffer(signature)?;
        Ok(match message {
            Message::Whole(message) => CryptographicEngine::VerifySignature(&key, &buffer(message)?, &signature),
            Message::Digest(digest) => {
                CryptographicEngine::VerifySignatureWithHashInput(&key, &buffer(digest)?, &signature)
            }
        }?)
    }

    fn chain(&self, request: ChainRequest<'_>) -> Result<Chain, Unavailable> {
        let certificate = certificate(request.certificate)?;
        // O certificado que o Windows não lê não ajuda a montar a cadeia, e não a impede.
        let others: Vec<_> = request
            .others
            .iter()
            .filter_map(|other| self::certificate(other).ok())
            .map(Some)
            .collect();
        let parameters = ChainBuildingParameters::new()?;
        parameters.SetNetworkRetrievalEnabled(false)?;
        parameters.SetAuthorityInformationAccessEnabled(false)?;
        parameters.SetRevocationCheckEnabled(false)?;
        parameters.SetCurrentTimeValidationEnabled(false)?;
        parameters.SetValidationTimestamp(date_time(request.at))?;
        parameters.EnhancedKeyUsages()?.Append(&HSTRING::from(request.usage))?;
        match request.roots {
            #[cfg(test)]
            Roots::System => {
                for root in &self.roots {
                    parameters.ExclusiveTrustRoots()?.Append(&self::certificate(root)?)?;
                }
            }
            #[cfg(not(test))]
            Roots::System => {}
            // Para o Windows, a lista vazia são as raízes do computador, o contrário do pedido.
            Roots::Only([]) => return Err(Unavailable::Failed("there is no root to accept".to_owned())),
            Roots::Only(roots) => {
                for root in roots {
                    parameters.ExclusiveTrustRoots()?.Append(&self::certificate(root)?)?;
                }
            }
        }
        #[cfg(test)]
        {
            parameters.SetNetworkRetrievalEnabled(self.is_online)?;
            parameters.SetAuthorityInformationAccessEnabled(self.is_online)?;
        }

        let building =
            certificate.BuildChainWithParametersAsync(&IIterable::<Certificate>::from(others), &parameters)?;
        let (sender, receiver) = mpsc::channel();
        building.when(move |built| {
            // Quem pediu pode ter desistido de esperar.
            drop(sender.send(built));
        })?;
        let left = request.deadline.saturating_duration_since(Instant::now());
        let built = match receiver.recv_timeout(left) {
            Ok(built) => built?,
            Err(RecvTimeoutError::Timeout) => {
                building.Cancel()?;
                return Err(Unavailable::TimedOut);
            }
            Err(RecvTimeoutError::Disconnected) => {
                return Err(Unavailable::Failed("the chain was abandoned".to_owned()));
            }
        };
        let certificates = built
            .GetCertificates(true)?
            .into_iter()
            .map(|certificate| bytes(&certificate.GetCertificateBlob()?))
            .collect::<WindowsResult<_>>()?;
        Ok(Chain {
            status: status(built.Validate()?),
            certificates,
        })
    }
}

/// O que `result` diz. O que não se conhece é defeito, e nunca confiança.
const fn status(result: ChainValidationResult) -> ChainStatus {
    match result {
        ChainValidationResult::Success => ChainStatus::Trusted,
        ChainValidationResult::Untrusted | ChainValidationResult::IncompleteChain => ChainStatus::Unknown,
        ChainValidationResult::Revoked => ChainStatus::Blocked,
        ChainValidationResult::WrongUsage => ChainStatus::WrongUsage,
        ChainValidationResult::Expired => ChainStatus::Expired,
        _ => ChainStatus::Broken,
    }
}

fn algorithm_name(scheme: Scheme) -> WindowsResult<HSTRING> {
    match scheme {
        Scheme::RsaPkcs1(Digest::Sha256) => AsymmetricAlgorithmNames::RsaSignPkcs1Sha256(),
        Scheme::RsaPkcs1(Digest::Sha384) => AsymmetricAlgorithmNames::RsaSignPkcs1Sha384(),
        Scheme::RsaPkcs1(Digest::Sha512) => AsymmetricAlgorithmNames::RsaSignPkcs1Sha512(),
        Scheme::RsaPss(Digest::Sha256) => AsymmetricAlgorithmNames::RsaSignPssSha256(),
        Scheme::RsaPss(Digest::Sha384) => AsymmetricAlgorithmNames::RsaSignPssSha384(),
        Scheme::RsaPss(Digest::Sha512) => AsymmetricAlgorithmNames::RsaSignPssSha512(),
        Scheme::Ecdsa(Curve::P256) => AsymmetricAlgorithmNames::EcdsaP256Sha256(),
        Scheme::Ecdsa(Curve::P384) => AsymmetricAlgorithmNames::EcdsaP384Sha384(),
        Scheme::Ecdsa(Curve::P521) => AsymmetricAlgorithmNames::EcdsaP521Sha512(),
    }
}

fn certificate(bytes: &[u8]) -> WindowsResult<Certificate> {
    Certificate::CreateCertificate(&buffer(bytes)?)
}

fn buffer(bytes: &[u8]) -> WindowsResult<IBuffer> {
    CryptographicBuffer::CreateFromByteArray(bytes)
}

fn bytes(buffer: &IBuffer) -> WindowsResult<Vec<u8>> {
    let mut copy = Array::new();
    CryptographicBuffer::CopyToByteArray(buffer, &mut copy)?;
    Ok(copy.to_vec())
}

const fn date_time(moment: Moment) -> DateTime {
    DateTime {
        UniversalTime: moment
            .0
            .saturating_add(SECONDS_FROM_1601)
            .saturating_mul(TICKS_PER_SECOND),
    }
}

impl From<Error> for Unavailable {
    fn from(error: Error) -> Self {
        Self::Failed(error.to_string())
    }
}
