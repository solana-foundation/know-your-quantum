use codama::{CodamaAccount, CodamaType};
use core::mem::size_of;
use pinocchio::{error::ProgramError, AccountView, Address, ProgramResult};

use crate::errors::KnowYourQuantumError;

const DISCRIMINATOR_OFFSET: usize = 0;
const SCHEME_OFFSET: usize = DISCRIMINATOR_OFFSET + size_of::<u8>();
const BUMP_OFFSET: usize = SCHEME_OFFSET + size_of::<u8>();
const STATUS_OFFSET: usize = BUMP_OFFSET + size_of::<u8>();
const SLOT_OFFSET: usize = STATUS_OFFSET + size_of::<u8>();
const OWNER_OFFSET: usize = SLOT_OFFSET + size_of::<u64>();
pub const PAYLOAD_OFFSET: usize = OWNER_OFFSET + size_of::<Address>();

#[repr(C)]
#[derive(CodamaAccount)]
#[codama(field("discriminator", number(u8), value = 1))]
#[codama(discriminator(field = "discriminator"))]
#[codama(seed(type = string(utf8), value = "pq"))]
#[codama(seed(name = "owner", type = public_key))]
#[codama(seed(name = "scheme", type = number(u8)))]
pub struct Record {
    /// Post-quantum signature scheme of the committed key
    pub scheme: Scheme,
    /// Canonical bump of the record PDA
    pub bump: u8,
    /// Whether the payload can still be written
    pub status: Status,
    /// Slot at which the record was finalized, zero while pending
    pub slot: u64,
    /// Ed25519 wallet that registered the commitment
    pub owner: Address,
    /// Post-quantum public key followed by its signature over the registration message
    #[codama(type = bytes)]
    pub payload: [u8; 0],
}

#[repr(u8)]
#[derive(Copy, Clone, Debug, PartialEq, CodamaType)]
pub enum Scheme {
    MlDsa44,
    SlhDsaSha2Small128,
}

impl Scheme {
    pub const fn public_key_len(self) -> usize {
        match self {
            Self::MlDsa44 => 1_312,
            Self::SlhDsaSha2Small128 => 32,
        }
    }

    pub const fn signature_len(self) -> usize {
        match self {
            Self::MlDsa44 => 2_420,
            Self::SlhDsaSha2Small128 => 7_856,
        }
    }
}

impl TryFrom<u8> for Scheme {
    type Error = ProgramError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::MlDsa44),
            1 => Ok(Self::SlhDsaSha2Small128),
            _ => Err(KnowYourQuantumError::InvalidScheme.into()),
        }
    }
}

#[repr(u8)]
#[derive(Copy, Clone, Debug, PartialEq, CodamaType)]
pub enum Status {
    Pending,
    Finalized,
}

impl Record {
    pub const DISCRIMINATOR: u8 = 1;
    pub const SEED: &'static [u8] = b"pq";

    pub const fn len(scheme: Scheme) -> usize {
        PAYLOAD_OFFSET + scheme.public_key_len() + scheme.signature_len()
    }

    pub fn initialize(account: &mut AccountView, scheme: Scheme, bump: u8, owner: &Address) -> ProgramResult {
        let mut data = account.try_borrow_mut()?;

        if data.len() != Self::len(scheme) {
            return Err(ProgramError::InvalidAccountData);
        }

        data[DISCRIMINATOR_OFFSET] = Self::DISCRIMINATOR;
        data[SCHEME_OFFSET] = scheme as u8;
        data[BUMP_OFFSET] = bump;
        data[STATUS_OFFSET] = Status::Pending as u8;
        data[OWNER_OFFSET..PAYLOAD_OFFSET].copy_from_slice(owner.as_ref());

        Ok(())
    }

    pub fn check_pending(account: &AccountView, owner: &Address) -> ProgramResult {
        if !account.owned_by(&crate::ID) {
            return Err(ProgramError::InvalidAccountOwner);
        }

        let data = account.try_borrow()?;

        if data.len() < PAYLOAD_OFFSET || data[DISCRIMINATOR_OFFSET] != Self::DISCRIMINATOR {
            return Err(ProgramError::InvalidAccountData);
        }

        if &data[OWNER_OFFSET..PAYLOAD_OFFSET] != owner.as_ref() {
            return Err(KnowYourQuantumError::RecordOwnerMismatch.into());
        }

        if data[STATUS_OFFSET] != Status::Pending as u8 {
            return Err(KnowYourQuantumError::AlreadyFinalized.into());
        }

        Ok(())
    }

    pub fn write_payload(account: &mut AccountView, offset: usize, bytes: &[u8]) -> ProgramResult {
        let mut data = account.try_borrow_mut()?;
        let start = PAYLOAD_OFFSET + offset;

        let target = start
            .checked_add(bytes.len())
            .and_then(|end| data.get_mut(start..end))
            .ok_or(KnowYourQuantumError::WriteOutOfBounds)?;
        target.copy_from_slice(bytes);

        Ok(())
    }

    pub fn finalize(account: &mut AccountView, slot: u64) -> ProgramResult {
        let mut data = account.try_borrow_mut()?;

        data[STATUS_OFFSET] = Status::Finalized as u8;
        data[SLOT_OFFSET..OWNER_OFFSET].copy_from_slice(&slot.to_le_bytes());

        Ok(())
    }
}
