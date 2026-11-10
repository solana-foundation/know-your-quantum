use pinocchio::{error::ProgramError, AccountView, ProgramResult};

use crate::{state::Record, utils::Context};

/// Close instruction.
///
/// # Accounts
/// 1. `owner` - The wallet that initialized the record (must be a signer)
/// 2. `record` - The pending record to close
/// 3. `destination` - The account that receives the record's lamports
///
/// # Security
/// 1. The owner account must be a signer and match the record owner
/// 2. The record must be owned by this program and still pending, so a
///    finalized record can never be closed and recreated with a later slot
pub struct CloseAccounts {
    record: AccountView,
    destination: AccountView,
}

impl TryFrom<&[AccountView]> for CloseAccounts {
    type Error = ProgramError;

    fn try_from(accounts: &[AccountView]) -> Result<Self, Self::Error> {
        let [owner, record, destination] = accounts else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };

        if !owner.is_signer() {
            return Err(ProgramError::MissingRequiredSignature);
        }

        Record::check_pending(record, owner.address())?;

        Ok(Self { record: *record, destination: *destination })
    }
}

pub struct Close {
    accounts: CloseAccounts,
}

impl<'info> TryFrom<Context<'info>> for Close {
    type Error = ProgramError;

    fn try_from(ctx: Context<'info>) -> Result<Self, Self::Error> {
        let accounts = CloseAccounts::try_from(ctx.accounts)?;

        if !ctx.data.is_empty() {
            return Err(ProgramError::InvalidInstructionData);
        }

        Ok(Self { accounts })
    }
}

impl Close {
    pub fn process(ctx: Context) -> ProgramResult {
        Self::try_from(ctx)?.execute()
    }

    pub fn execute(&mut self) -> ProgramResult {
        let record = &mut self.accounts.record;
        let destination = &mut self.accounts.destination;

        let lamports = destination.lamports().checked_add(record.lamports()).ok_or(ProgramError::ArithmeticOverflow)?;
        destination.set_lamports(lamports);
        record.set_lamports(0);

        record.close()
    }
}
