use pinocchio::{
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, ProgramResult,
};

use crate::{state::Record, utils::Context};

/// Finalize instruction.
///
/// # Accounts
/// 1. `owner` - The wallet that initialized the record (must be a signer)
/// 2. `record` - The pending record to finalize
///
/// # Security
/// 1. The owner account must be a signer and match the record owner
/// 2. The record must be owned by this program and still pending
pub struct FinalizeAccounts {
    record: AccountView,
}

impl TryFrom<&[AccountView]> for FinalizeAccounts {
    type Error = ProgramError;

    fn try_from(accounts: &[AccountView]) -> Result<Self, Self::Error> {
        let [owner, record] = accounts else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };

        if !owner.is_signer() {
            return Err(ProgramError::MissingRequiredSignature);
        }

        Record::check_pending(record, owner.address())?;

        Ok(Self { record: *record })
    }
}

pub struct Finalize {
    accounts: FinalizeAccounts,
}

impl<'info> TryFrom<Context<'info>> for Finalize {
    type Error = ProgramError;

    fn try_from(ctx: Context<'info>) -> Result<Self, Self::Error> {
        let accounts = FinalizeAccounts::try_from(ctx.accounts)?;

        if !ctx.data.is_empty() {
            return Err(ProgramError::InvalidInstructionData);
        }

        Ok(Self { accounts })
    }
}

impl Finalize {
    pub fn process(ctx: Context) -> ProgramResult {
        Self::try_from(ctx)?.execute()
    }

    pub fn execute(&mut self) -> ProgramResult {
        Record::finalize(&mut self.accounts.record, Clock::get()?.slot)
    }
}
