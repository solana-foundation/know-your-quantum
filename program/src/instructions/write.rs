use pinocchio::{error::ProgramError, AccountView, ProgramResult};

use crate::{state::Record, utils::Context};

/// Write instruction.
///
/// # Accounts
/// 1. `owner` - The wallet that initialized the record (must be a signer)
/// 2. `record` - The pending record to write into
///
/// # Security
/// 1. The owner account must be a signer and match the record owner
/// 2. The record must be owned by this program and still pending
/// 3. The write must stay within the payload
pub struct WriteAccounts {
    record: AccountView,
}

impl TryFrom<&[AccountView]> for WriteAccounts {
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

pub struct Write<'info> {
    accounts: WriteAccounts,
    offset: usize,
    bytes: &'info [u8],
}

impl<'info> TryFrom<Context<'info>> for Write<'info> {
    type Error = ProgramError;

    fn try_from(ctx: Context<'info>) -> Result<Self, Self::Error> {
        let accounts = WriteAccounts::try_from(ctx.accounts)?;

        let (offset, bytes) = ctx.data.split_first_chunk::<2>().ok_or(ProgramError::InvalidInstructionData)?;

        if bytes.is_empty() {
            return Err(ProgramError::InvalidInstructionData);
        }

        Ok(Self { accounts, offset: u16::from_le_bytes(*offset) as usize, bytes })
    }
}

impl Write<'_> {
    pub fn process(ctx: Context) -> ProgramResult {
        Write::try_from(ctx)?.execute()
    }

    pub fn execute(&mut self) -> ProgramResult {
        Record::write_payload(&mut self.accounts.record, self.offset, self.bytes)
    }
}
