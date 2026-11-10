use know_your_quantum_client::{
    accounts::Record,
    programs::KNOW_YOUR_QUANTUM_ID,
    types::{Scheme, Status},
};
use know_your_quantum_verifier::{registration_message, verify_record, VerifyError};
use solana_address::{address, Address};

const OWNER: Address = address!("9C6hybhQ6Aycep9jaUnP6uL9ZYvDjUp1aSkFWPUFJtpj");
const MAINNET: Address = address!("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
const DEVNET: Address = address!("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");

const VECTORS: [(Scheme, &[u8]); 2] = [
    (Scheme::MlDsa44, include_bytes!("vectors/ml_dsa_44.bin")),
    (Scheme::SlhDsaSha2Small128, include_bytes!("vectors/slh_dsa_sha2_128s.bin")),
];

fn record(scheme: Scheme, payload: &[u8]) -> Record {
    Record {
        discriminator: 1,
        scheme,
        bump: 255,
        status: Status::Finalized,
        slot: 42,
        owner: OWNER,
        payload: payload.into(),
    }
}

fn verify<'a>(record: &'a Record, genesis: &Address) -> Result<&'a [u8], VerifyError> {
    verify_record(record, genesis.as_array(), &KNOW_YOUR_QUANTUM_ID)
}

#[test]
fn accepts_registrations_signed_by_the_typescript_client() {
    for (scheme, payload) in VECTORS {
        let record = record(scheme, payload);
        let public_key = verify(&record, &MAINNET).unwrap();
        assert_eq!(public_key, &payload[..public_key.len()]);
    }
}

#[test]
fn rejects_registrations_out_of_context() {
    for (scheme, payload) in VECTORS {
        let valid = record(scheme, payload);
        assert_eq!(verify(&valid, &DEVNET), Err(VerifyError::BadSignature));
        assert_eq!(
            verify_record(&valid, MAINNET.as_array(), &Address::new_from_array([9; 32])),
            Err(VerifyError::BadSignature)
        );

        let mut other_owner = valid.clone();
        other_owner.owner = Address::new_from_array([9; 32]);
        assert_eq!(verify(&other_owner, &MAINNET), Err(VerifyError::BadSignature));

        let mut pending = valid.clone();
        pending.status = Status::Pending;
        assert_eq!(verify(&pending, &MAINNET), Err(VerifyError::NotFinalized));

        let mut tampered = payload.to_vec();
        *tampered.last_mut().unwrap() ^= 1;
        assert_eq!(verify(&record(scheme, &tampered), &MAINNET), Err(VerifyError::BadSignature));

        assert_eq!(verify(&record(scheme, &payload[1..]), &MAINNET), Err(VerifyError::PayloadLength));
    }
}

#[test]
fn registration_message_layout() {
    let message = registration_message(&OWNER, MAINNET.as_array(), &KNOW_YOUR_QUANTUM_ID, Scheme::SlhDsaSha2Small128);
    assert_eq!(message.len(), 20 + 32 + 32 + 32 + 1);
    assert_eq!(&message[..20], b"know-your-quantum/v1");
    assert_eq!(&message[20..52], MAINNET.as_ref());
    assert_eq!(&message[52..84], KNOW_YOUR_QUANTUM_ID.as_ref());
    assert_eq!(&message[84..116], OWNER.as_ref());
    assert_eq!(message[116], 1);
}

fn hex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn standard_keygen_reproduces_the_typescript_keys() {
    let [(_, ml_dsa), (_, slh_dsa)] = VECTORS;

    let seed = hex("92998fc0d255f6fd35e9780546db390899b51b3614087970696be3da56a15e05");
    let key = ml_dsa::SigningKey::<ml_dsa::MlDsa44>::from_seed(seed.as_slice().try_into().unwrap());
    assert_eq!(ml_dsa::signature::Keypair::verifying_key(&key).encode().as_slice(), &ml_dsa[..1312]);

    let seed = hex("65f2fd864c7a38a6c20f7cb1d883a440a3f1fe9b520d38ab4a7ee9855c5f464786622b398754b77242bac7ab5fd27d0b");
    let key = slh_dsa::SigningKey::<slh_dsa::Sha2_128s>::slh_keygen_internal(&seed[..16], &seed[16..32], &seed[32..]);
    let public_key: &slh_dsa::VerifyingKey<slh_dsa::Sha2_128s> = key.as_ref();
    assert_eq!(public_key.to_bytes().as_slice(), &slh_dsa[..32]);
}
