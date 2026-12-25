//! A cadeia até as raízes que o app traz ([`Anchors`]).
//!
//! Quem a monta e lhe aplica as regras (RFC 5280 §6) é a `rustls-webpki`, a mesma biblioteca com
//! que o `rustls` confere o certificado de um site: o prazo, quem pode emitir, a quantos elos, os
//! nomes e os usos permitidos, e a extensão obrigatória que não se conhece. A conta de cada
//! assinatura fica com o sistema, por [`Platform::verifies`].
//!
//! O motor de cadeias do Windows não serve aqui. Dar a ele as próprias raízes
//! (`ExclusiveTrustRoots`) falha no Windows 11 24H2 e no Server 2025, com qualquer certificado
//! (<https://github.com/dotnet/runtime/issues/116977>). O que ele tem ordem de recusar continua
//! recusado: [`Platform::refuses`].

use std::fmt;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use rustls_pki_types::{
    AlgorithmIdentifier, CertificateDer, InvalidSignature, SignatureVerificationAlgorithm, UnixTime, alg_id,
};
use webpki::{
    EndEntityCert, Error, ExtendedKeyUsageValidator, KeyPurposeId, KeyPurposeIdIter, RequiredEkuNotFoundContext,
    VerifiedPath,
};

use crate::Reason;
use crate::algorithm::{Curve, Digest, Key, Scheme};
use crate::anchors::Anchors;
use crate::certificate::{ANY_USAGE, Certificate};
use crate::der::{BIT_STRING, Reader, SEQUENCE, encode};
use crate::platform::{Chain, ChainRequest, ChainStatus, Message, Platform, Unavailable};

/// Os métodos com que um emissor pode ter assinado: a chave dele, a assinatura e a conta. São os
/// mesmos que se aceitam na assinatura do documento.
const METHODS: [(AlgorithmIdentifier, AlgorithmIdentifier, Scheme); 6] = [
    (
        alg_id::RSA_ENCRYPTION,
        alg_id::RSA_PKCS1_SHA256,
        Scheme::RsaPkcs1(Digest::Sha256),
    ),
    (
        alg_id::RSA_ENCRYPTION,
        alg_id::RSA_PKCS1_SHA384,
        Scheme::RsaPkcs1(Digest::Sha384),
    ),
    (
        alg_id::RSA_ENCRYPTION,
        alg_id::RSA_PKCS1_SHA512,
        Scheme::RsaPkcs1(Digest::Sha512),
    ),
    (alg_id::ECDSA_P256, alg_id::ECDSA_SHA256, Scheme::Ecdsa(Curve::P256)),
    (alg_id::ECDSA_P384, alg_id::ECDSA_SHA384, Scheme::Ecdsa(Curve::P384)),
    (alg_id::ECDSA_P521, alg_id::ECDSA_SHA512, Scheme::Ecdsa(Curve::P521)),
];

/// A cadeia do certificado de `request` até uma das raízes de `anchors`.
///
/// # Errors
///
/// [`Unavailable`] quando `platform` não fez uma das contas, ou o prazo acabou: não chegar à raiz
/// e não ter como saber são respostas diferentes.
pub fn to_anchors(
    request: ChainRequest<'_>,
    anchors: Anchors<'_>,
    platform: &impl Platform,
) -> Result<Chain, Unavailable> {
    let roots: Vec<_> = anchors
        .roots
        .iter()
        .map(|&(root, _)| CertificateDer::from(root))
        .collect();
    let trusted = roots
        .iter()
        .map(webpki::anchor_from_trusted_cert)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| Unavailable::Failed(format!("a root of the app is not readable: {error}")))?;
    let others: Vec<_> = request
        .others
        .iter()
        .chain(anchors.helpers)
        .map(|&other| CertificateDer::from(other))
        .collect();
    let holder = CertificateDer::from(request.certificate);

    let watch = Watch {
        deadline: request.deadline,
        failure: Mutex::default(),
    };
    let methods = METHODS.map(|(key, signature, scheme)| Method {
        key,
        signature,
        scheme,
        platform,
        watch: &watch,
    });
    let methods = methods
        .each_ref()
        .map(|method| -> &dyn SignatureVerificationAlgorithm { method });
    let usage = WatchedUsage {
        id: request.usage.id,
        watch: &watch,
    };
    let refused = |error: &Error| Chain {
        status: status(error),
        certificates: Vec::new(),
    };

    let holder = match EndEntityCert::try_from(&holder) {
        Ok(holder) => holder,
        Err(error) => return Ok(refused(&error)),
    };
    // Nenhum certificado que interesse é de antes de 1970.
    let at = Duration::from_secs(u64::try_from(request.at.0).unwrap_or_default());
    let path = holder.verify_for_usage(
        &methods,
        &trusted,
        &others,
        UnixTime::since_unix_epoch(at),
        usage,
        None,
        Some(&is_sound),
    );
    let path = match path {
        Ok(path) => path,
        Err(error) => return watch.into_failure().map_or_else(|| Ok(refused(&error)), Err),
    };
    let root = trusted
        .iter()
        .zip(anchors.roots)
        .find(|(trusted, _)| *trusted == path.anchor());
    let issuers = path.intermediate_certificates().map(|issuer| issuer.der().to_vec());
    let certificates: Vec<_> = std::iter::once(request.certificate.to_vec())
        .chain(issuers)
        .chain(root.map(|(_, (root, _))| root.to_vec()))
        .collect();
    let status = if platform.refuses(&certificates, request.deadline)? {
        ChainStatus::Blocked
    } else {
        ChainStatus::Trusted
    };
    Ok(Chain { status, certificates })
}

/// Recusa no caminho o que a biblioteca não olha:
///
/// - o emissor que diz para que serve a chave dele, e não é para emitir. Ela só vê se ele se diz
///   emissor;
/// - o endereço de e-mail escrito só no nome do titular, quando um emissor acima dele tem os
///   endereços limitados (RFC 5280 §4.2.1.10). Ela só confere os da extensão própria.
fn is_sound(path: &VerifiedPath<'_>) -> Result<(), Error> {
    let holder = path.end_entity().der();
    let mut has_loose_email = read(&holder)?.has_loose_email();
    // Do emissor do titular para cima.
    for issuer in path.intermediate_certificates() {
        let issuer = issuer.der();
        let issuer = read(&issuer)?;
        if !issuer.may_issue() {
            return Err(Error::EndEntityUsedAsCa);
        }
        if has_loose_email && issuer.limits_emails() {
            return Err(Error::NameConstraintViolation);
        }
        has_loose_email |= issuer.has_loose_email();
    }
    Ok(())
}

fn read<'a>(certificate: &'a CertificateDer<'_>) -> Result<Certificate<'a>, Error> {
    Certificate::read(certificate).map_err(|_| Error::BadDer)
}

/// O que a recusa diz. A que não se conhece é defeito, e nunca confiança.
const fn status(error: &Error) -> ChainStatus {
    match error {
        Error::UnknownIssuer => ChainStatus::Unknown,
        Error::CertExpired { .. } | Error::CertNotValidYet { .. } => ChainStatus::Expired,
        Error::RequiredEkuNotFoundContext(_) => ChainStatus::WrongUsage,
        _ => ChainStatus::Broken,
    }
}

/// O prazo do trabalho e a primeira conta que o sistema não fez. A biblioteca só entende "bate" e
/// "não bate", e a diferença entre "não bate" e "não se sabe" fica aqui.
#[derive(Debug)]
struct Watch {
    deadline: Instant,
    failure: Mutex<Option<Unavailable>>,
}

impl Watch {
    /// Se já não adianta continuar.
    fn is_over(&self) -> bool {
        let mut failure = self.failure.lock().unwrap_or_else(PoisonError::into_inner);
        if failure.is_none() && Instant::now() >= self.deadline {
            *failure = Some(Unavailable::TimedOut);
        }
        failure.is_some()
    }

    fn fail(&self, error: Unavailable) {
        let mut failure = self.failure.lock().unwrap_or_else(PoisonError::into_inner);
        failure.get_or_insert(error);
    }

    fn into_failure(self) -> Option<Unavailable> {
        self.failure.into_inner().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Um método com que um emissor pode ter assinado, com a conta feita pelo sistema.
struct Method<'a, P> {
    key: AlgorithmIdentifier,
    signature: AlgorithmIdentifier,
    scheme: Scheme,
    platform: &'a P,
    watch: &'a Watch,
}

impl<P> fmt::Debug for Method<'_, P> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Method")
            .field("scheme", &self.scheme)
            .finish_non_exhaustive()
    }
}

impl<P: Platform> SignatureVerificationAlgorithm for Method<'_, P> {
    fn verify_signature(&self, public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<(), InvalidSignature> {
        if self.watch.is_over() {
            return Err(InvalidSignature);
        }
        // A biblioteca entrega a chave sem o embrulho, e o sistema a quer com ele.
        let bits = encode(BIT_STRING, &[&[0], public_key]);
        let whole = encode(SEQUENCE, &[&encode(SEQUENCE, &[self.key.as_ref()]), &bits]);
        let plain = read_key(&whole).and_then(|key| self.scheme.plain_signature(signature, key));
        let Ok(plain) = plain else {
            return Err(InvalidSignature);
        };
        match self
            .platform
            .verifies(self.scheme, &whole, Message::Whole(message), &plain)
        {
            Ok(true) => Ok(()),
            Ok(false) => Err(InvalidSignature),
            Err(error) => {
                self.watch.fail(error);
                Err(InvalidSignature)
            }
        }
    }

    fn public_key_alg_id(&self) -> AlgorithmIdentifier {
        self.key
    }

    fn signature_alg_id(&self) -> AlgorithmIdentifier {
        self.signature
    }
}

fn read_key(whole: &[u8]) -> Result<Key, Reason> {
    Key::read(&Reader::new(whole).read(SEQUENCE)?)
}

/// O uso que a cadeia tem de permitir, em cada certificado que declara algum.
///
/// A biblioteca pergunta por ele a cada certificado que experimenta, e é o que deixa o prazo
/// valer também para o arquivo que a faça dar voltas sem conta nenhuma a fazer.
struct WatchedUsage<'a> {
    id: &'static [u8],
    watch: &'a Watch,
}

impl ExtendedKeyUsageValidator for WatchedUsage<'_> {
    fn validate(&self, usages: KeyPurposeIdIter<'_, '_>) -> Result<(), Error> {
        if self.watch.is_over() {
            // Das recusas que encerram a procura, a que mais se parece com esta.
            return Err(Error::MaximumPathBuildCallsExceeded);
        }
        let usages = usages.collect::<Result<Vec<_>, _>>()?;
        let accepted = [self.id, ANY_USAGE].map(KeyPurposeId::new);
        if usages.is_empty() || usages.iter().any(|usage| accepted.contains(usage)) {
            return Ok(());
        }
        Err(Error::RequiredEkuNotFoundContext(RequiredEkuNotFoundContext {}))
    }
}
