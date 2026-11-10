use codama::CodamaInstructions;

use crate::state::Scheme;

/// Instructions for Know Your Quantum. The program dispatches on the
/// discriminator in `lib.rs`; this enum only describes the wire format for the IDL.
#[repr(C, u8)]
#[derive(Clone, Debug, PartialEq, CodamaInstructions)]
pub enum KnowYourQuantumInstruction {
    /// Create a pending record for a post-quantum public key and its signature.
    #[codama(account(
        name = "payer",
        signer,
        writable,
        default_value = payer,
        docs = "Account that will pay for the record account"
    ))]
    #[codama(account(name = "owner", signer, docs = "Wallet committing to its post-quantum key"))]
    #[codama(account(
        name = "record",
        writable,
        default_value = pda("record", [account("owner"), argument("scheme")]),
        docs = "Record account to be created"
    ))]
    #[codama(account(
        name = "system_program",
        default_value = program("system"),
        docs = "System Program used to create the record account"
    ))]
    Init { scheme: Scheme } = 0,

    /// Write a chunk of the payload of a pending record.
    #[codama(account(name = "owner", signer, docs = "Wallet that initialized the record"))]
    #[codama(account(name = "record", writable, docs = "Pending record to write into"))]
    Write {
        offset: u16,
        #[codama(type = bytes)]
        bytes: [u8; 0],
    } = 1,

    /// Freeze a pending record and stamp it with the current slot.
    #[codama(account(name = "owner", signer, docs = "Wallet that initialized the record"))]
    #[codama(account(name = "record", writable, docs = "Pending record to finalize"))]
    Finalize = 2,

    /// Close a pending record and reclaim its rent.
    #[codama(account(name = "owner", signer, docs = "Wallet that initialized the record"))]
    #[codama(account(name = "record", writable, docs = "Pending record to close"))]
    #[codama(account(name = "destination", writable, docs = "Account that receives the record's lamports"))]
    Close = 3,
}

pub mod close;
pub mod finalize;
pub mod init;
pub mod write;

pub use close::Close;
pub use finalize::Finalize;
pub use init::Init;
pub use write::Write;
