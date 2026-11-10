#![no_std]

use instructions::*;
use pinocchio::{address::declare_id, entrypoint, error::ProgramError, AccountView, Address, ProgramResult};
use solana_security_txt::security_txt;
use utils::Context;

pub mod errors;
pub mod instructions;
pub mod state;
pub mod utils;

entrypoint!(process_instruction);

declare_id!("kyqg5nUcw7mZP8zR9omdRn4efvk9HsHkZFYJe51WPtn");

security_txt! {
    name: "Know Your Quantum Program",
    project_url: "https://github.com/solana-foundation/know-your-quantum",
    contacts: "link:https://github.com/solana-foundation/know-your-quantum/security/advisories/new",
    policy: "https://github.com/solana-foundation/know-your-quantum/security/policy",
    source_code: "https://github.com/solana-foundation/know-your-quantum"
}

fn process_instruction(_program_id: &Address, accounts: &mut [AccountView], instruction_data: &[u8]) -> ProgramResult {
    let (discriminator, data) = instruction_data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    let accounts = &*accounts;

    match discriminator {
        0 => Init::process(Context { accounts, data }),
        1 => Write::process(Context { accounts, data }),
        2 => Finalize::process(Context { accounts, data }),
        3 => Close::process(Context { accounts, data }),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}
