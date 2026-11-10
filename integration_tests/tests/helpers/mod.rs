#![allow(dead_code)]

use know_your_quantum_client::{
    accounts::Record,
    errors::KnowYourQuantumError,
    instructions::{CloseBuilder, FinalizeBuilder, InitBuilder, WriteBuilder},
    types::{Scheme, Status},
};
use know_your_quantum_verifier::{public_key_len, signature_len};
use litesvm::LiteSVM;
use solana_address::Address;
use solana_instruction::Instruction;
use solana_instruction_error::InstructionError;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

pub use know_your_quantum_client::programs::KNOW_YOUR_QUANTUM_ID as PROGRAM_ID;
pub use solana_sdk_ids::system_program::ID as SYSTEM_PROGRAM_ID;

pub const SCHEMES: [Scheme; 2] = [Scheme::MlDsa44, Scheme::SlhDsaSha2Small128];
pub const START_SLOT: u64 = 1_000;
pub const PAYLOAD_OFFSET: usize = 44;
pub const CHUNK: usize = 900;

pub fn payload_len(scheme: Scheme) -> usize {
    public_key_len(scheme) + signature_len(scheme)
}

pub fn record_len(scheme: Scheme) -> usize {
    PAYLOAD_OFFSET + payload_len(scheme)
}

pub fn svm() -> LiteSVM {
    let mut svm = LiteSVM::new();
    let out_dir = std::env::var("SBF_OUT_DIR")
        .unwrap_or_else(|_| concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy").into());
    svm.add_program_from_file(PROGRAM_ID, std::path::Path::new(&out_dir).join("know_your_quantum.so")).unwrap();
    svm.warp_to_slot(START_SLOT);
    svm
}

pub fn funded_keypair(svm: &mut LiteSVM) -> Keypair {
    let keypair = Keypair::new();
    svm.airdrop(&keypair.pubkey(), 10_000_000_000).unwrap();
    keypair
}

pub fn record_pda(owner: &Address, scheme: Scheme) -> (Address, u8) {
    Record::find_pda(owner, scheme as u8)
}

pub fn init_ix(payer: &Address, owner: &Address, record: &Address, scheme: Scheme) -> Instruction {
    InitBuilder::new().payer(*payer).owner(*owner).record(*record).scheme(scheme).instruction()
}

pub fn write_ix(owner: &Address, record: &Address, offset: u16, bytes: &[u8]) -> Instruction {
    WriteBuilder::new().owner(*owner).record(*record).offset(offset).bytes(bytes.into()).instruction()
}

pub fn finalize_ix(owner: &Address, record: &Address) -> Instruction {
    FinalizeBuilder::new().owner(*owner).record(*record).instruction()
}

pub fn close_ix(owner: &Address, record: &Address, destination: &Address) -> Instruction {
    CloseBuilder::new().owner(*owner).record(*record).destination(*destination).instruction()
}

pub fn init(svm: &mut LiteSVM, payer: &Keypair, owner: &Keypair, scheme: Scheme) -> Result<Address, TransactionError> {
    let record = record_pda(&owner.pubkey(), scheme).0;
    send(svm, init_ix(&payer.pubkey(), &owner.pubkey(), &record, scheme), &[payer, owner]).map(|_| record)
}

pub fn upload(svm: &mut LiteSVM, owner: &Keypair, record: &Address, payload: &[u8]) {
    for (i, chunk) in payload.chunks(CHUNK).enumerate() {
        send(svm, write_ix(&owner.pubkey(), record, (i * CHUNK) as u16, chunk), &[owner]).unwrap();
    }
}

pub fn finalize(svm: &mut LiteSVM, owner: &Keypair, record: &Address) -> Result<(), TransactionError> {
    send(svm, finalize_ix(&owner.pubkey(), record), &[owner])
}

pub fn payload(scheme: Scheme, seed: u8) -> Vec<u8> {
    (0..payload_len(scheme)).map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed) | 1).collect()
}

pub fn expected_record(
    scheme: Scheme,
    bump: u8,
    status: Status,
    slot: u64,
    owner: &Address,
    payload: &[u8],
) -> Vec<u8> {
    [&[1, scheme as u8, bump, status as u8][..], &slot.to_le_bytes(), owner.as_ref(), payload].concat()
}

pub fn send(svm: &mut LiteSVM, ix: Instruction, signers: &[&Keypair]) -> Result<(), TransactionError> {
    let tx = Transaction::new_signed_with_payer(&[ix], Some(&signers[0].pubkey()), signers, svm.latest_blockhash());
    let result = svm.send_transaction(tx).map(|_| ()).map_err(|e| e.err);
    svm.expire_blockhash();
    result
}

pub fn custom(error: KnowYourQuantumError) -> TransactionError {
    instruction_error(InstructionError::Custom(error as u32))
}

pub fn instruction_error(error: InstructionError) -> TransactionError {
    TransactionError::InstructionError(0, error)
}

pub fn lamports(svm: &LiteSVM, address: &Address) -> u64 {
    svm.get_account(address).map_or(0, |account| account.lamports)
}
