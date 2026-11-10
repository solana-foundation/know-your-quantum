use ml_dsa::{EncodedVerifyingKey, MlDsa44};
use slh_dsa::{signature::Verifier, Sha2_128s};
use solana_address::Address;

use know_your_quantum_client::{
    accounts::Record,
    types::{Scheme, Status},
};

pub const DOMAIN: &[u8] = b"know-your-quantum/v1";

pub fn public_key_len(scheme: Scheme) -> usize {
    match scheme {
        Scheme::MlDsa44 => 1312,
        Scheme::SlhDsaSha2Small128 => 32,
    }
}

pub fn signature_len(scheme: Scheme) -> usize {
    match scheme {
        Scheme::MlDsa44 => 2420,
        Scheme::SlhDsaSha2Small128 => 7856,
    }
}

pub fn registration_message(owner: &Address, genesis_hash: &[u8; 32], program_id: &Address, scheme: Scheme) -> Vec<u8> {
    [DOMAIN, genesis_hash, program_id.as_ref(), owner.as_ref(), &[scheme as u8]].concat()
}

pub fn split_payload(scheme: Scheme, payload: &[u8]) -> Option<(&[u8], &[u8])> {
    let public_key_len = public_key_len(scheme);
    (payload.len() == public_key_len + signature_len(scheme)).then(|| payload.split_at(public_key_len))
}

pub fn verify_signature(scheme: Scheme, public_key: &[u8], signature: &[u8], message: &[u8]) -> bool {
    match scheme {
        Scheme::MlDsa44 => {
            let (Ok(key), Ok(signature)) = (
                EncodedVerifyingKey::<MlDsa44>::try_from(public_key),
                ml_dsa::Signature::<MlDsa44>::try_from(signature),
            ) else {
                return false;
            };
            ml_dsa::VerifyingKey::<MlDsa44>::decode(&key).verify(message, &signature).is_ok()
        }
        Scheme::SlhDsaSha2Small128 => {
            let (Ok(key), Ok(signature)) = (
                slh_dsa::VerifyingKey::<Sha2_128s>::try_from(public_key),
                slh_dsa::Signature::<Sha2_128s>::try_from(signature),
            ) else {
                return false;
            };
            key.verify(message, &signature).is_ok()
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum VerifyError {
    #[error("record is not finalized")]
    NotFinalized,
    #[error("payload length does not match scheme")]
    PayloadLength,
    #[error("post-quantum signature does not verify")]
    BadSignature,
}

pub fn verify_record<'a>(
    record: &'a Record,
    genesis_hash: &[u8; 32],
    program_id: &Address,
) -> Result<&'a [u8], VerifyError> {
    if record.status != Status::Finalized {
        return Err(VerifyError::NotFinalized);
    }
    let (public_key, signature) = split_payload(record.scheme, &record.payload).ok_or(VerifyError::PayloadLength)?;
    let message = registration_message(&record.owner, genesis_hash, program_id, record.scheme);
    if verify_signature(record.scheme, public_key, signature, &message) {
        Ok(public_key)
    } else {
        Err(VerifyError::BadSignature)
    }
}
