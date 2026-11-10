use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};

use crate::{
    errors::KnowYourQuantumError,
    state::{Record, Scheme},
    utils::Context,
};

/// Init instruction.
///
/// # Accounts
/// 1. `payer` - The account that will pay for the record account
/// 2. `owner` - The wallet committing to its post-quantum key (must be a signer)
/// 3. `record` - The record PDA `["pq", owner, [scheme]]` to be created
/// 4. `system_program` - The System Program
///
/// # Security
/// 1. The owner account must be a signer
/// 2. The record address must be the canonical PDA
/// 3. The record must not already be registered
pub struct InitAccounts {
    payer: AccountView,
    owner: AccountView,
    record: AccountView,
}

impl TryFrom<&[AccountView]> for InitAccounts {
    type Error = ProgramError;

    fn try_from(accounts: &[AccountView]) -> Result<Self, Self::Error> {
        let [payer, owner, record, _system_program] = accounts else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };

        if !owner.is_signer() {
            return Err(ProgramError::MissingRequiredSignature);
        }

        Ok(Self { payer: *payer, owner: *owner, record: *record })
    }
}

pub struct Init {
    accounts: InitAccounts,
    scheme: Scheme,
}

impl<'info> TryFrom<Context<'info>> for Init {
    type Error = ProgramError;

    fn try_from(ctx: Context<'info>) -> Result<Self, Self::Error> {
        let accounts = InitAccounts::try_from(ctx.accounts)?;

        let [scheme] = ctx.data else {
            return Err(ProgramError::InvalidInstructionData);
        };
        let scheme = Scheme::try_from(*scheme)?;

        Ok(Self { accounts, scheme })
    }
}

impl Init {
    pub fn process(ctx: Context) -> ProgramResult {
        Self::try_from(ctx)?.execute()
    }

    pub fn execute(&mut self) -> ProgramResult {
        let record = &self.accounts.record;
        let scheme = [self.scheme as u8];
        let space = Record::len(self.scheme);

        let (address, bump) = Address::try_find_program_address(
            &[Record::SEED, self.accounts.owner.address().as_ref(), &scheme],
            &crate::ID,
        )
        .ok_or(ProgramError::InvalidSeeds)?;

        if address.ne(record.address()) {
            return Err(KnowYourQuantumError::InvalidRecordAddress.into());
        }

        if record.owned_by(&crate::ID) {
            return Err(KnowYourQuantumError::AlreadyRegistered.into());
        }

        let lamports = Rent::get()?.try_minimum_balance(space)?;

        let bump = [bump];
        let seeds = [
            Seed::from(Record::SEED),
            Seed::from(self.accounts.owner.address().as_ref()),
            Seed::from(&scheme),
            Seed::from(&bump),
        ];
        let signers = [Signer::from(&seeds)];

        if record.lamports() > 0 {
            Allocate { account: record, space: space as u64 }.invoke_signed(&signers)?;

            Assign { account: record, owner: &crate::ID }.invoke_signed(&signers)?;

            if record.lamports() < lamports {
                Transfer { from: &self.accounts.payer, to: record, lamports: lamports - record.lamports() }.invoke()?;
            }
        } else {
            CreateAccount { from: &self.accounts.payer, to: record, lamports, space: space as u64, owner: &crate::ID }
                .invoke_signed(&signers)?;
        }

        Record::initialize(&mut self.accounts.record, self.scheme, bump[0], self.accounts.owner.address())
    }
}
