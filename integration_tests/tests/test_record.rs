use helpers::{
    close_ix, custom, expected_record, finalize, finalize_ix, funded_keypair, init, init_ix, instruction_error,
    lamports, payload, payload_len, record_len, record_pda, send, svm, upload, write_ix, PROGRAM_ID, SCHEMES,
    START_SLOT, SYSTEM_PROGRAM_ID,
};
use know_your_quantum_client::{
    accounts::Record,
    errors::KnowYourQuantumError::*,
    types::{Scheme, Status},
};
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_instruction_error::InstructionError;
use solana_signer::Signer;

mod helpers;

const FEE: u64 = 5_000;

#[test]
fn full_flow_stores_payload_and_stamps_finalize_slot() {
    for scheme in SCHEMES {
        let mut svm = svm();
        let owner = funded_keypair(&mut svm);
        let record = init(&mut svm, &owner, &owner, scheme).unwrap();
        let data = payload(scheme, 7);

        upload(&mut svm, &owner, &record, &data);
        svm.warp_to_slot(5_000);
        finalize(&mut svm, &owner, &record).unwrap();

        let bump = record_pda(&owner.pubkey(), scheme).1;
        let account = svm.get_account(&record).unwrap();
        assert_eq!(account.owner, PROGRAM_ID);
        assert_eq!(account.lamports, svm.minimum_balance_for_rent_exemption(record_len(scheme)));
        assert_eq!(account.data, expected_record(scheme, bump, Status::Finalized, 5_000, &owner.pubkey(), &data));
    }
}

#[test]
fn init_creates_zeroed_pending_record_paid_by_owner() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let before = lamports(&svm, &owner.pubkey());

    let record = init(&mut svm, &owner, &owner, Scheme::MlDsa44).unwrap();

    let (pda, bump) = record_pda(&owner.pubkey(), Scheme::MlDsa44);
    let rent = svm.minimum_balance_for_rent_exemption(record_len(Scheme::MlDsa44));
    let zeros = vec![0; payload_len(Scheme::MlDsa44)];
    assert_eq!(record, pda);
    assert_eq!(
        svm.get_account(&record).unwrap().data,
        expected_record(Scheme::MlDsa44, bump, Status::Pending, 0, &owner.pubkey(), &zeros)
    );
    assert_eq!(lamports(&svm, &owner.pubkey()), before - rent - FEE);
}

#[test]
fn sponsored_init_charges_payer_and_records_owner() {
    let mut svm = svm();
    let payer = funded_keypair(&mut svm);
    let owner = funded_keypair(&mut svm);
    let owner_before = lamports(&svm, &owner.pubkey());

    let record = init(&mut svm, &payer, &owner, Scheme::SlhDsaSha2Small128).unwrap();

    let bump = record_pda(&owner.pubkey(), Scheme::SlhDsaSha2Small128).1;
    let zeros = vec![0; payload_len(Scheme::SlhDsaSha2Small128)];
    assert_eq!(
        svm.get_account(&record).unwrap().data,
        expected_record(Scheme::SlhDsaSha2Small128, bump, Status::Pending, 0, &owner.pubkey(), &zeros)
    );
    assert_eq!(lamports(&svm, &owner.pubkey()), owner_before);
}

#[test]
fn attacker_cannot_init_for_another_owner() {
    let mut svm = svm();
    let attacker = funded_keypair(&mut svm);
    let victim = funded_keypair(&mut svm);
    let record = record_pda(&victim.pubkey(), Scheme::MlDsa44).0;
    let mut ix = init_ix(&attacker.pubkey(), &victim.pubkey(), &record, Scheme::MlDsa44);
    ix.accounts[1].is_signer = false;

    assert_eq!(send(&mut svm, ix, &[&attacker]), Err(instruction_error(InstructionError::MissingRequiredSignature)));
    assert!(svm.get_account(&record).is_none());
    init(&mut svm, &victim, &victim, Scheme::MlDsa44).unwrap();
}

#[test]
fn second_init_fails_while_pending_and_after_finalize() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let record = init(&mut svm, &owner, &owner, Scheme::MlDsa44).unwrap();
    upload(&mut svm, &owner, &record, &payload(Scheme::MlDsa44, 1));
    let pending = svm.get_account(&record).unwrap();

    assert_eq!(init(&mut svm, &owner, &owner, Scheme::MlDsa44), Err(custom(AlreadyRegistered)));
    assert_eq!(svm.get_account(&record).unwrap(), pending);

    finalize(&mut svm, &owner, &record).unwrap();
    let finalized = svm.get_account(&record).unwrap();
    svm.warp_to_slot(9_000);
    assert_eq!(init(&mut svm, &owner, &owner, Scheme::MlDsa44), Err(custom(AlreadyRegistered)));
    assert_eq!(svm.get_account(&record).unwrap(), finalized);
}

#[test]
fn same_owner_holds_independent_records_per_scheme() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let ml_dsa = init(&mut svm, &owner, &owner, Scheme::MlDsa44).unwrap();
    let slh_dsa = init(&mut svm, &owner, &owner, Scheme::SlhDsaSha2Small128).unwrap();
    let (ml_dsa_data, slh_dsa_data) = (payload(Scheme::MlDsa44, 1), payload(Scheme::SlhDsaSha2Small128, 2));

    upload(&mut svm, &owner, &ml_dsa, &ml_dsa_data);
    upload(&mut svm, &owner, &slh_dsa, &slh_dsa_data);
    finalize(&mut svm, &owner, &ml_dsa).unwrap();

    let (ml_dsa_bump, slh_dsa_bump) =
        (record_pda(&owner.pubkey(), Scheme::MlDsa44).1, record_pda(&owner.pubkey(), Scheme::SlhDsaSha2Small128).1);
    assert_eq!(
        svm.get_account(&ml_dsa).unwrap().data,
        expected_record(Scheme::MlDsa44, ml_dsa_bump, Status::Finalized, START_SLOT, &owner.pubkey(), &ml_dsa_data)
    );
    assert_eq!(
        svm.get_account(&slh_dsa).unwrap().data,
        expected_record(Scheme::SlhDsaSha2Small128, slh_dsa_bump, Status::Pending, 0, &owner.pubkey(), &slh_dsa_data)
    );
}

#[test]
fn unknown_scheme_is_rejected() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);

    for scheme in [2, 255] {
        let record = Record::find_pda(&owner.pubkey(), scheme).0;
        let ix = Instruction {
            data: vec![0, scheme],
            ..init_ix(&owner.pubkey(), &owner.pubkey(), &record, Scheme::MlDsa44)
        };
        assert_eq!(send(&mut svm, ix, &[&owner]), Err(custom(InvalidScheme)));
    }
}

#[test]
fn record_address_must_be_owner_and_scheme_pda() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let other = funded_keypair(&mut svm);

    for record in
        [record_pda(&other.pubkey(), Scheme::MlDsa44).0, record_pda(&owner.pubkey(), Scheme::SlhDsaSha2Small128).0]
    {
        let ix = init_ix(&owner.pubkey(), &owner.pubkey(), &record, Scheme::MlDsa44);
        assert_eq!(send(&mut svm, ix, &[&owner]), Err(custom(InvalidRecordAddress)));
        assert!(svm.get_account(&record).is_none());
    }
}

#[test]
fn prefunded_record_is_initialized_and_kept_rent_exempt() {
    for scheme in SCHEMES {
        let rent = svm().minimum_balance_for_rent_exemption(record_len(scheme));

        for prefund in [1, rent / 2, rent + 1_000_000] {
            let mut svm = svm();
            let owner = funded_keypair(&mut svm);
            let (record, bump) = record_pda(&owner.pubkey(), scheme);
            svm.set_account(record, Account::new(prefund, 0, &SYSTEM_PROGRAM_ID)).unwrap();
            let before = lamports(&svm, &owner.pubkey());

            init(&mut svm, &owner, &owner, scheme).unwrap();

            let account = svm.get_account(&record).unwrap();
            let zeros = vec![0; payload_len(scheme)];
            assert_eq!(account.owner, PROGRAM_ID);
            assert_eq!(account.lamports, prefund.max(rent));
            assert_eq!(account.data, expected_record(scheme, bump, Status::Pending, 0, &owner.pubkey(), &zeros));
            assert_eq!(lamports(&svm, &owner.pubkey()), before - FEE - rent.saturating_sub(prefund));
        }
    }
}

#[test]
fn malformed_instruction_data_is_rejected() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let record = record_pda(&owner.pubkey(), Scheme::MlDsa44).0;

    for data in [vec![], vec![0], vec![0, 0, 0], vec![4], vec![255, 0]] {
        let ix = Instruction { data, ..init_ix(&owner.pubkey(), &owner.pubkey(), &record, Scheme::MlDsa44) };
        assert_eq!(send(&mut svm, ix, &[&owner]), Err(instruction_error(InstructionError::InvalidInstructionData)));
    }
    assert!(svm.get_account(&record).is_none());

    init(&mut svm, &owner, &owner, Scheme::MlDsa44).unwrap();
    let mut ixs = Vec::new();
    for data in [vec![1], vec![1, 0], vec![1, 0, 0]] {
        ixs.push(Instruction { data, ..write_ix(&owner.pubkey(), &record, 0, &[]) });
    }
    ixs.push(Instruction { data: vec![2, 0], ..finalize_ix(&owner.pubkey(), &record) });
    ixs.push(Instruction { data: vec![3, 0], ..close_ix(&owner.pubkey(), &record, &owner.pubkey()) });

    for ix in ixs {
        assert_eq!(send(&mut svm, ix, &[&owner]), Err(instruction_error(InstructionError::InvalidInstructionData)));
    }
}

#[test]
fn writes_land_at_offset_in_any_order_and_last_write_wins() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let record = init(&mut svm, &owner, &owner, Scheme::MlDsa44).unwrap();
    let data = payload(Scheme::MlDsa44, 3);
    let len = data.len();

    send(&mut svm, write_ix(&owner.pubkey(), &record, 800, &data[800..]), &[&owner]).unwrap();
    send(&mut svm, write_ix(&owner.pubkey(), &record, 0, &[0xEE; 900]), &[&owner]).unwrap();
    send(&mut svm, write_ix(&owner.pubkey(), &record, 0, &data[..900]), &[&owner]).unwrap();

    let account = svm.get_account(&record).unwrap();
    assert_eq!(account.data.len(), record_len(Scheme::MlDsa44));
    assert_eq!(&account.data[44..44 + len], &data[..]);
}

#[test]
fn write_past_payload_end_is_rejected() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let record = init(&mut svm, &owner, &owner, Scheme::MlDsa44).unwrap();
    let len = payload_len(Scheme::MlDsa44);
    let before = svm.get_account(&record).unwrap();

    for (offset, size) in [(len, 1), (len - 1, 2), (u16::MAX as usize, 1)] {
        let ix = write_ix(&owner.pubkey(), &record, offset as u16, &vec![1; size]);
        assert_eq!(send(&mut svm, ix, &[&owner]), Err(custom(WriteOutOfBounds)));
    }
    assert_eq!(svm.get_account(&record).unwrap(), before);

    send(&mut svm, write_ix(&owner.pubkey(), &record, (len - 1) as u16, &[9]), &[&owner]).unwrap();
    assert_eq!(*svm.get_account(&record).unwrap().data.last().unwrap(), 9);
}

#[test]
fn only_record_owner_can_write_finalize_or_close() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let attacker = funded_keypair(&mut svm);
    let record = init(&mut svm, &owner, &owner, Scheme::MlDsa44).unwrap();
    let before = svm.get_account(&record).unwrap();

    let forged = [
        write_ix(&attacker.pubkey(), &record, 0, &[1; 32]),
        finalize_ix(&attacker.pubkey(), &record),
        close_ix(&attacker.pubkey(), &record, &attacker.pubkey()),
    ];
    for ix in forged {
        assert_eq!(send(&mut svm, ix, &[&attacker]), Err(custom(RecordOwnerMismatch)));
    }

    let unsigned = [
        write_ix(&owner.pubkey(), &record, 0, &[1; 32]),
        finalize_ix(&owner.pubkey(), &record),
        close_ix(&owner.pubkey(), &record, &attacker.pubkey()),
    ];
    for mut ix in unsigned {
        ix.accounts[0] = AccountMeta::new_readonly(owner.pubkey(), false);
        assert_eq!(
            send(&mut svm, ix, &[&attacker]),
            Err(instruction_error(InstructionError::MissingRequiredSignature))
        );
    }

    assert_eq!(svm.get_account(&record).unwrap(), before);
}

#[test]
fn finalized_record_cannot_be_written_finalized_or_closed() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let record = init(&mut svm, &owner, &owner, Scheme::MlDsa44).unwrap();
    upload(&mut svm, &owner, &record, &payload(Scheme::MlDsa44, 5));
    finalize(&mut svm, &owner, &record).unwrap();
    let finalized = svm.get_account(&record).unwrap();
    svm.warp_to_slot(9_000);

    let ixs = [
        write_ix(&owner.pubkey(), &record, 0, &[1; 32]),
        finalize_ix(&owner.pubkey(), &record),
        close_ix(&owner.pubkey(), &record, &owner.pubkey()),
    ];
    for ix in ixs {
        assert_eq!(send(&mut svm, ix, &[&owner]), Err(custom(AlreadyFinalized)));
    }
    assert_eq!(svm.get_account(&record).unwrap(), finalized);
}

#[test]
fn close_pending_record_refunds_destination_and_allows_reinit() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let destination = funded_keypair(&mut svm);
    let record = init(&mut svm, &owner, &owner, Scheme::SlhDsaSha2Small128).unwrap();
    upload(&mut svm, &owner, &record, &payload(Scheme::SlhDsaSha2Small128, 9));
    let rent = lamports(&svm, &record);
    let before = lamports(&svm, &destination.pubkey());

    send(&mut svm, close_ix(&owner.pubkey(), &record, &destination.pubkey()), &[&owner]).unwrap();

    assert!(svm.get_account(&record).is_none_or(|account| account.lamports == 0 && account.data.is_empty()));
    assert_eq!(lamports(&svm, &destination.pubkey()), before + rent);

    init(&mut svm, &owner, &owner, Scheme::SlhDsaSha2Small128).unwrap();
    let bump = record_pda(&owner.pubkey(), Scheme::SlhDsaSha2Small128).1;
    let zeros = vec![0; payload_len(Scheme::SlhDsaSha2Small128)];
    assert_eq!(
        svm.get_account(&record).unwrap().data,
        expected_record(Scheme::SlhDsaSha2Small128, bump, Status::Pending, 0, &owner.pubkey(), &zeros)
    );
}

#[test]
fn accounts_not_created_by_init_are_rejected() {
    let mut svm = svm();
    let owner = funded_keypair(&mut svm);
    let record = record_pda(&owner.pubkey(), Scheme::MlDsa44).0;
    let mut forged =
        expected_record(Scheme::MlDsa44, 255, Status::Pending, 0, &owner.pubkey(), &payload(Scheme::MlDsa44, 0));

    svm.set_account(record, Account { data: forged.clone(), ..Account::new(1_000_000_000, 0, &SYSTEM_PROGRAM_ID) })
        .unwrap();
    assert_eq!(
        send(&mut svm, write_ix(&owner.pubkey(), &record, 0, &[1]), &[&owner]),
        Err(instruction_error(InstructionError::InvalidAccountOwner))
    );

    forged[0] = 2;
    svm.set_account(record, Account { data: forged, ..Account::new(1_000_000_000, 0, &PROGRAM_ID) }).unwrap();
    assert_eq!(
        send(&mut svm, finalize_ix(&owner.pubkey(), &record), &[&owner]),
        Err(instruction_error(InstructionError::InvalidAccountData))
    );
}
