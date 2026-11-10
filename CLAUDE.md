# CLAUDE.md

Solana program (Pinocchio) where an Ed25519 wallet stores a future post-quantum
public key and that key's signature over the wallet address, frozen and
timestamped by slot. Codama derive macros
describe the program, `program/build.rs` writes the IDL, and Codama renderers
generate the Rust and TypeScript clients. Build/test recipes: `just --list`.
Program overview, account layout and errors: [`README.md`](./README.md).

## Gotchas

**Wire format is not Anchor's.** The instruction discriminator is one byte,
routed in `program/src/lib.rs`, and the `Record` account discriminator is one
byte (`1`) at offset 0. Instruction data is `[0, scheme]` (`Init`),
`[1, offset u16 LE, bytes...]` (`Write`), `[2]` (`Finalize`) and `[3]`
(`Close`), with no length prefixes. Anything that assumes Anchor or Borsh defaults will
mis-decode it.

**The account layout is a commitment.** `Record` has a 44-byte header with
fixed offsets in `state/record.rs`, followed by the public key and signature
sized by `Scheme::public_key_len` and `Scheme::signature_len`. The scheme byte is part of the PDA seeds
`["pq", owner, [scheme]]`. Reordering fields, renumbering `Scheme` variants or
changing the seeds orphans every record already registered. Add schemes only by
appending.

**Finalized records are write-once on purpose.** `Write` and `Close` only work
while the record is `Pending`, and `Finalize` stamps the slot. There must be
no instruction that changes or closes a finalized record: the finalization
slot is the whole point, and anything that could rewrite or recreate one
breaks the cutoff argument. Closing a pending record is fine because the
cutoff only looks at finalized records. `AlreadyRegistered` is detected by
program ownership of the PDA, not by reading data.

**A pre-funded PDA is a supported path.** Anyone can send lamports to a record
address before it exists, which makes `CreateAccount` fail. `Init`
therefore branches on `record.lamports() > 0` and uses `Allocate` + `Assign`
signed by the PDA, then tops up rent with `Transfer`. Keep both branches
covered by tests.

**The post-quantum signature is never verified on chain.** It is stored for
off-chain verification over
`"know-your-quantum/v1" || genesis_hash || program_id || owner || scheme`. Do not add on-chain
verification or a uniqueness index on the public key: a bogus record only
harms the wallet that made it, because lookups always start from the Ed25519
address.

**Post-quantum key derivation is a commitment too.** `clients/typescript/src/pq.ts`
derives keys with HKDF-SHA512 over the owner's Ed25519 signature of
`derivationMessage` (the `@solana/kit` v0 off-chain envelope, application
domain `program_id`), salt `DOMAIN`, info
`genesis_hash || program_id || owner || scheme`, and keygen from
`@noble/post-quantum`. Every source of the key, a keypair file, a recovery
phrase or a Ledger, goes through that one signature: do not add a path that
derives from the secret directly. Changing any of that, or the noble version's keygen
output, silently changes every user's key, and records already finalized can
then no longer be reproduced. The frozen vectors in `test/pq.test.ts` must never
be edited to make a test pass. `@noble/post-quantum` is pinned to an exact
version and bundled by tsup (`noExternal`), so consumers cannot swap it.

**Schemes must have standardized seeded keygen.** ML-DSA (FIPS 204) and
SLH-DSA (FIPS 205) define key generation from a seed, so noble and RustCrypto
derive identical keys, and the Rust test checks exactly that. Do not add a
scheme whose seeded keygen is implementation-specific (Falcon is): its keys
would depend on one library forever. `verifier/tests/vectors/` holds
payloads signed by the TypeScript client, and `test/pq.test.ts` checks they
still match the frozen derivation, so both clients test against the same bytes.

**The CLI runs from TypeScript source against the built client.** `cli/src/kyq.ts`
runs on Node's type stripping and imports `@solana/know-your-quantum` from the
workspace package's `dist`, so build the client (`just build-client`) before
running it. The published package is a single tsup bundle (`just build-cli`,
`cli/dist/kyq.js`) with every dependency inlined except the Ledger HID
transport (`@ledgerhq/hw-transport-node-hid-noevents`, native `node-hid`), the
one runtime dependency. It is loaded through `createRequire` only under
`--ledger`, so esbuild leaves it out and nothing else needs the native module;
the workspace denies `node-hid` its build script, so `--ledger` on real
hardware only works from an install. `just cli-test` runs against that bundle,
not the source. Registration is CLI-only on purpose: do not add a web flow that asks
a wallet to sign anything the key is derived from. The CLI only sends v1
transactions (active on every public cluster), which need resource limits set
by simulation (a v1 message without them fails the loaded accounts cap), and
`getRegisterTransactions` sizes messages with those limits included. A local
validator without the `enable_tx_v1` feature cannot run the CLI. `just
cli-test` (`cli/test/`) runs the CLI against an embedded Surfpool
(`@solana/surfpool`) with that feature enabled; the CLI takes `--ws` because Surfpool's WebSocket port is not the RPC port
plus one.

**`--ledger` talks APDUs directly, and the Ledger app cannot sign v1 yet.**
`ledger()` in `cli/src/kyq.ts` sends GET_PUBKEY (`0x05`), SIGN (`0x06`) and
SIGN_OFFCHAIN (`0x07`) itself instead of using `@ledgerhq/hw-app-solana`,
whose ESM build does not load in plain Node. The Ledger signs the derivation
message like any other wallet. The Ledger Solana app (1.16.1) rejects v1
transactions while parsing the header (`0x6a80`/`0x6a81`), so `--ledger`
registration fails until it ships v1 support. The CLI has no emulator code:
with `KYQ_SPECULOS_URL` set, `cli/test/kyq.test.ts` runs it with
`--require cli/test/speculos.cjs`, a module hook that answers the HID transport
import with one that talks to a Speculos emulator. The `ledger-test` CI job
builds the Solana app at a pinned commit, runs Speculos (default seed) and
runs `just cli-test` with it. The Ledger tests are skipped without that
variable.

**The IDL is written by a build script, not a CLI.** `program/build.rs` emits
`idl/know_your_quantum.json` only when `GENERATE_IDL` is set, which
`pnpm run generate-idl` does; an ordinary `cargo build` leaves the file alone.
The IDL embeds the workspace version, so bumping `version` in the root
`Cargo.toml` is not complete until `just generate-clients` has run and the IDL
diff is committed. `just check-generated` catches it, and CI fails on it.

**Codama reads the source, so annotations are the contract.** Account lists,
argument types, PDA seeds and account defaults come from `#[codama(...)]`
attributes on `instructions/mod.rs` and `state/record.rs`; the instruction
enum is never used at runtime.

**Generated client sources are gitignored.** `clients/*/src/generated/` is
produced by `just generate-clients`. Never hand-edit it, and never commit it.

**Integration tests need the built `.so` on disk.** `cargo test` alone does
not build it. Run `just integration-test`, which runs `cargo-build-sbf` first
and sets `SBF_OUT_DIR` to `target/sbpf-solana-solana/release`.

**`AccountView` is `Copy`.** Instruction structs hold account views by value
and `execute` takes `&mut self`. A copy points at the same runtime account,
so a lamport or data write through any copy is visible through all of them,
and the runtime borrow flags still apply.

**`#![no_std]` still links `std`.** The program's own code avoids `std`, but
the `codama` dependency is not `no_std`, so `std` ends up in the binary and
`entrypoint!` uses its panic handler. `nostd_panic_handler!` fails with a
duplicate `panic_impl`.

**Rent comes from `lamports_per_byte` alone.** Pinocchio 0.11's `Rent`
ignores the exemption threshold, which matches the live clusters (threshold
1.0). Test runtimes that still report a 2.0 threshold under-fund every account
the program creates; litesvm does not.

**litesvm holds `solana-address` at 2.7.** litesvm 0.18 requires
`solana-address ~2.7.0`, and the program shares the workspace lockfile, so the
program cannot take 2.8 until a litesvm release relaxes that bound. litesvm
also sets the Rust floor: bumping it means bumping `rust-toolchain.toml` and
the CI setup action together.

**`declare_id!` in `program/src/lib.rs` is parsed twice by text.** The
`program-id` recipe seds it, and Codama only recognizes the unqualified macro
call. Keep it a single literal line.

**The program is not deployed.** There is no deploy recipe or release
workflow. The program keypair lives at `keys/know_your_quantum-keypair.json`,
which is gitignored; never commit it or read it into a log. The program must
be made immutable before any cutoff slot is relied on.

## Conventions

- Pinocchio, never `anchor-lang`.
- Each instruction lives in `instructions/` as an accounts struct validated in
  `TryFrom<&[AccountView]>`, an instruction struct parsed in
  `TryFrom<Context>`, and `process` / `execute`.
- Ownership, signer, discriminator and PDA derivation are all checked
  explicitly; there is no framework doing it.
- Crate versions are inherited from the workspace, so one edit in the root
  `Cargo.toml` moves the program and the Rust client together. The TypeScript
  client's version lives in `clients/typescript/package.json` and must be
  bumped separately.
- Releases are tagged per artifact: `program-vX.Y.Z`, `rust-client-vX.Y.Z`
  (pushed by the `Publish Rust Client` workflow), `ts-client-vX.Y.Z`
  (pushed by `Publish TypeScript Client`) and `cli-vX.Y.Z` (pushed by
  `Publish CLI`). Move the `[Unreleased]` section of
  the matching `CHANGELOG.md` under a version heading in the same change that
  bumps the version.
