use codama::CodamaErrors;
use pinocchio::error::ProgramError;
use thiserror::Error;

impl From<KnowYourQuantumError> for ProgramError {
    fn from(e: KnowYourQuantumError) -> Self {
        ProgramError::Custom(e as u32)
    }
}

#[derive(Debug, Copy, Clone, Error, CodamaErrors)]
pub enum KnowYourQuantumError {
    #[error("Unknown post-quantum signature scheme")]
    InvalidScheme = 0,
    #[error("Record address does not match the derived PDA")]
    InvalidRecordAddress,
    #[error("Record is already registered")]
    AlreadyRegistered,
    #[error("Record is finalized and can no longer change")]
    AlreadyFinalized,
    #[error("Record belongs to a different owner")]
    RecordOwnerMismatch,
    #[error("Write extends past the end of the record payload")]
    WriteOutOfBounds,
}
