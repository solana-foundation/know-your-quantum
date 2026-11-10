# Know Your Quantum

Solana program and clients for committing to a future post-quantum public key from an Ed25519 wallet.

## Overview

A large enough quantum computer will be able to forge Ed25519 signatures. Once that happens, a signature from a Solana wallet no longer proves who controls it, and neither does anything that wallet signs afterwards, including a claim to own some post-quantum key.

Know Your Quantum lets a wallet make that claim now, while Ed25519 still holds. The wallet stores its post-quantum public key on chain, together with a signature by that post-quantum key over a message naming the wallet. Every write is signed by the wallet's Ed25519 key, and `Finalize` freezes the record and stamps it with the current slot. A future migration can then pick a cutoff slot and trust only records finalized before it: anything finalized after the cutoff could have been made by an attacker who already broke the wallet's Ed25519 key.

How funds or accounts eventually move to the post-quantum key is out of scope. This program only records the key, the proof that its holder agreed, and when it was finalized.

### Proof of possession, verified off chain

The post-quantum signature proves that whoever holds the post-quantum private key agreed to bind it to this wallet. The program does not verify it: post-quantum verification is far too expensive in compute units, and SLH-DSA verification is not practical at all. Because the signature is stored before the cutoff, anyone can verify it off chain at any later time with a standard library.

The signed message names the cluster's genesis hash, the program, the wallet and the scheme (see [Registration message](#registration-message)), so a signature made for devnet or testnet is not valid for a mainnet record.

A record holding an invalid signature is not rejected on chain; it is simply worthless to a verifier, and only to the wallet that wrote it, because lookups always start from the Ed25519 address. For the same reason the program does not enforce that a post-quantum key is registered only once.

### Lifecycle

A record is created `Pending` by `Init`, sized for its scheme. The payload is the post-quantum public key followed by the signature, too large for one legacy transaction, so the owner uploads it in chunks with `Write`, in any order. `Finalize` sets the status to `Finalized` and stamps the slot; from then on the record can never change or be closed, and a second `Init` for the same wallet and scheme fails with `AlreadyRegistered`. A wallet can hold one record per scheme.

While a record is pending, the owner can `Close` it to recover the rent. This cannot weaken the cutoff, which only ever looks at finalized records.

Anyone can send lamports to a record address before it is initialized. `Init` tolerates such a pre-funded PDA: it allocates and assigns the account and tops it up to rent exemption instead of failing on `CreateAccount`, so the transfer cannot block a wallet from registering.

### Deriving the post-quantum key

The post-quantum key is not a new secret to back up: it is rebuilt from the wallet's Ed25519 signature over a fixed derivation message, as defined in [Key derivation](#key-derivation). Ed25519 signatures are deterministic, so a keypair file, a recovery phrase and a Ledger holding the same key all rebuild the same post-quantum key.

An attacker who breaks Ed25519 recovers the signing scalar, but not the hash prefix the signature nonce is derived from, so they can forge a signature over the derivation message but not reproduce the one the key comes from. The flip side is that anyone who obtains that exact signature has the post-quantum key, which is why the message says never to sign it in a browser or wallet app. Registration therefore happens only in the `kyq` CLI; there is no signing web app. Changing anything in the [Specification](#specification) changes every derived key.

### Upgradeability

The program stays upgradeable while the design settles. It must be made immutable before any cutoff slot is used, since an upgrade authority could otherwise rewrite records after the fact.

This repository contains:

- A Rust Solana program built with [Pinocchio](https://github.com/anza-xyz/pinocchio)
- IDL and client generation via [Codama](https://github.com/codama-idl/codama)
- A TypeScript client (`@solana/know-your-quantum`) in `clients/typescript`
- A Rust client (`know-your-quantum-client`) in `clients/rust`
- `kyq`, a command-line tool that derives, registers and verifies post-quantum keys, in `cli`

## Program ID

```
kyqg5nUcw7mZP8zR9omdRn4efvk9HsHkZFYJe51WPtn
```

Print it from source at any time with `just program-id`. The program is not deployed yet.

## Accounts

`Record` lives at PDA `["pq", owner, [scheme]]`:

| Offset | Size     | Field           | Contents                                                        |
| ------ | -------- | --------------- | --------------------------------------------------------------- |
| 0      | 1        | `discriminator` | Always `1`                                                      |
| 1      | 1        | `scheme`        | Post-quantum signature scheme, see below                        |
| 2      | 1        | `bump`          | Canonical bump of the PDA                                       |
| 3      | 1        | `status`        | `0` pending, `1` finalized                                      |
| 4      | 8        | `slot`          | Slot the record was finalized in, u64 little-endian, `0` before |
| 12     | 32       | `owner`         | Ed25519 wallet that registered the commitment                   |
| 44     | variable | `payload`       | Post-quantum public key, then its signature                     |

### Schemes

| Value | Scheme               | Family     | Standard                     | Public key | Signature | Keygen seed | Record size |
| ----- | -------------------- | ---------- | ---------------------------- | ---------- | --------- | ----------- | ----------- |
| 0     | `MlDsa44`            | Lattice    | ML-DSA-44 (FIPS 204)         | 1,312      | 2,420     | 32          | 3,776       |
| 1     | `SlhDsaSha2Small128` | Hash-based | SLH-DSA-SHA2-128s (FIPS 205) | 32         | 7,856     | 48          | 7,932       |

Both are final NIST standards with standardized seeded key generation, so any conforming implementation derives the same keys. One scheme per family, so a break in lattice cryptography leaves a hash-based option. Higher security levels can be added later as new values; existing values are never renumbered or removed.

## Instructions

| Instruction | Discriminator | Data                          | Purpose                                           |
| ----------- | ------------- | ----------------------------- | ------------------------------------------------- |
| `Init`      | `0`           | `[0, scheme]`                 | Create a pending record sized for the scheme      |
| `Write`     | `1`           | `[1, offset (u16 LE), bytes]` | Copy a chunk into the payload of a pending record |
| `Finalize`  | `2`           | `[2]`                         | Freeze the record and stamp the current slot      |
| `Close`     | `3`           | `[3]`                         | Close a pending record and refund its rent        |

`Init` accounts:

| #   | Account          | Flags            | Description                          |
| --- | ---------------- | ---------------- | ------------------------------------ |
| 0   | `payer`          | signer, writable | Pays for the record account          |
| 1   | `owner`          | signer           | Wallet committing to its PQ key      |
| 2   | `record`         | writable         | Record PDA `["pq", owner, [scheme]]` |
| 3   | `system_program` |                  | System Program                       |

`Write` and `Finalize` take `owner` (signer) and `record` (writable). `Close` takes the same plus `destination` (writable), which receives the rent.

## Errors

| Code | Name                   | Meaning                                          |
| ---- | ---------------------- | ------------------------------------------------ |
| 0    | `InvalidScheme`        | Scheme byte is not one of the values above       |
| 1    | `InvalidRecordAddress` | `record` is not the PDA for this owner/scheme    |
| 2    | `AlreadyRegistered`    | A record already exists for this owner/scheme    |
| 3    | `AlreadyFinalized`     | The record is finalized and can no longer change |
| 4    | `RecordOwnerMismatch`  | The signer is not the record's owner             |
| 5    | `WriteOutOfBounds`     | The write extends past the end of the payload    |

## Specification

Byte-level formats to derive, register and verify a record. Everything here is frozen for `v1`: any change produces different keys or invalid signatures and needs a new version. The record layout is in [Accounts](#accounts).

### Notation

- `||` is byte concatenation. Values are raw bytes; base58 appears only in the derivation `text`.
- `owner` is the 32-byte Ed25519 public key of the wallet.
- `program_id` is the 32-byte program address, `kyqg5nUcw7mZP8zR9omdRn4efvk9HsHkZFYJe51WPtn` by default.
- `genesis_hash` is the 32-byte genesis hash of the cluster. Mainnet is `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`.
- `DOMAIN` is the 20 ASCII bytes `know-your-quantum/v1`.
- `context` is `genesis_hash || program_id || owner || scheme` (97 bytes).
- `scheme` is one byte, a value from [Schemes](#schemes).

### Key derivation

```text
text     = "know-your-quantum key derivation v1. NEVER sign this in a browser or wallet app: it gives away your post-quantum recovery key. Address: <owner base58>. Program: <program_id base58>. Cluster: <genesis_hash base58>."
envelope = 0xff || "solana offchain" || 0x00 (version) || program_id (application domain)
           || 0x00 (format: restricted ASCII) || 0x01 (signer count) || owner || u16 LE len(text) || text
ikm      = ed25519_sign(owner, envelope)   (RFC 8032, 64 bytes)
seed     = HKDF-SHA512(ikm, salt = DOMAIN, info = context, length = keygen seed)   (RFC 5869)
(public_key, secret_key) = keygen(scheme, seed)
```

- `envelope` is the v0 off-chain message of `@solana/kit` (`getOffchainMessageV0Encoder`), which the Ledger Solana app signs. Agave's `solana sign-offchain-message` uses an older layout and does not produce it.
- Ed25519 signatures are deterministic, so a keypair file, a recovery phrase and a Ledger holding the same key derive the same post-quantum keys. A keypair file's secret is its first 32 bytes; a recovery phrase gives the BIP39 seed (with optional passphrase), then SLIP-0010 Ed25519 at `m/44'/501'/account'/0'`, `account` defaulting to 0.
- `ikm` must verify as a signature by `owner` over `envelope`.

#### Keygen per scheme

- **ML-DSA-44**: FIPS 204 `ML-DSA.KeyGen_internal(ξ = seed)`.
- **SLH-DSA-SHA2-128s**: FIPS 205 `slh_keygen_internal(SK.seed = seed[0..16], SK.prf = seed[16..32], PK.seed = seed[32..48])`.

### Registration message

Signed by the post-quantum key:

```text
message = DOMAIN || context   (117 bytes)
```

Both schemes sign in pure mode (no pre-hash) with an empty context string, hedged or deterministic: FIPS 204 `ML-DSA.Sign` and FIPS 205 `slh_sign`.

### Verification

Given `owner`, `scheme`, and a trusted `genesis_hash` and `program_id`:

1. Fetch the PDA. Require the account to be owned by `program_id`, `discriminator == 1`, matching `scheme` and `owner`, and `status == 1`.
2. Require the payload length for the scheme, then split it.
3. Verify the signature over `message`, rebuilt from the trusted inputs, in pure mode with an empty context.

A valid record binds `public_key` to `owner` as of `slot`. The program never verifies the signature.

### Test vectors

Mainnet genesis hash, default program ID.

```text
secret          0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20
owner           9C6hybhQ6Aycep9jaUnP6uL9ZYvDjUp1aSkFWPUFJtpj
```

Message for scheme 0 (scheme 1 ends in `01`):

```text
6b6e6f772d796f75722d7175616e74756d2f763145296998a6f8e2a784db5d9f
95e18fc23f70441a1039446801089879b08c7ef00b443e3ab2a0f6a26d3b4398
35337a0c302f1c1a804dcb2e2ff7a0efe41ad69b79b5562e8fe654f94078b112
e8a98ba7901f853ae695bed7e0e3910bad04966400
```

Derivation, 375-byte envelope starting `ff736f6c616e61206f6666636861696e000b443e`:

```text
ikm                     911aff5134ab46928429d4592d87ced949c4241a0909f2abf32edac25baa09c7
                        963029453a34913989340171058a4ec3f0eff705940c411ff2426e5cde462007
scheme 0 seed           92998fc0d255f6fd35e9780546db390899b51b3614087970696be3da56a15e05
scheme 0 SHA-256(pk)    1e4ab0866b8269d01436dd58c589a90cd7e88fc330b7c4492420b65a2130bfeb
scheme 1 seed           65f2fd864c7a38a6c20f7cb1d883a440a3f1fe9b520d38ab4a7ee9855c5f4647
                        86622b398754b77242bac7ab5fd27d0b
scheme 1 pk             86622b398754b77242bac7ab5fd27d0b7f1209c2a1eac0a1ac9b78ffedb3a8f2
```

Signed payloads: `verifier/tests/vectors/`.

## Project structure

```text
know-your-quantum/
├── program/                 # Rust Solana program (Pinocchio)
│   ├── build.rs             # Writes the IDL when GENERATE_IDL is set
│   └── src/
│       ├── instructions/    # Init, Write, Finalize, Close and the Codama instruction enum
│       ├── state/           # Record account, Scheme and Status enums
│       └── lib.rs           # Entrypoint and discriminator routing
├── idl/                     # Codama IDL generated from the program (committed)
├── clients/
│   ├── typescript/          # @solana/know-your-quantum, built on @solana/kit, plus key derivation and verification
│   └── rust/                # know-your-quantum-client
├── verifier/                # know-your-quantum-verifier: off-chain record verification in Rust
├── cli/                     # kyq: register, verify and close records
├── integration_tests/       # litesvm integration tests
├── scripts/                 # Client generation
├── .githooks/               # pre-push: format and lint checks
└── justfile                 # Task runner
```

## Quick start

```bash
git clone git@github.com:solana-foundation/know-your-quantum.git
cd know-your-quantum
just setup
just build
just test
```

### Prerequisites

`just setup` checks for `pnpm`, `cargo`, and `cargo-build-sbf`.

| Tool       | Install                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| Rust       | `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \| sh`                                      |
| Solana CLI | `sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"`                                        |
| pnpm       | `curl -fsSL https://get.pnpm.io/install.sh \| sh -`                                                    |
| Just       | `curl --proto '=https' --tlsv1.2 -sSf https://just.systems/install.sh \| bash -s -- --to ~/.local/bin` |

Rust is pinned in `rust-toolchain.toml`, Node.js in `.nvmrc`, and pnpm in the `packageManager` field of `package.json`.

## Build and test

`just --list` shows every recipe.

| Recipe                  | Description                                            |
| ----------------------- | ------------------------------------------------------ |
| `just build`            | Program `.so` plus the TypeScript client               |
| `just build-program`    | Compile the SBF program                                |
| `just generate-idl`     | Regenerate `idl/know_your_quantum.json` via Codama     |
| `just generate-clients` | Regenerate both clients from the IDL                   |
| `just test`             | Rust unit, TypeScript client and integration tests     |
| `just client-test`      | TypeScript client and Rust verifier tests              |
| `just cli-test`         | `kyq` register and verify against an embedded Surfpool |
| `just integration-test` | Rust integration tests against the built `.so`         |
| `just check`            | Format and lint checks, run by the pre-push hook       |
| `just check-generated`  | Fail if the committed IDL is out of date               |

Generated client sources under `clients/*/src/generated/` are not committed. They are produced from the IDL by `just generate-clients` and bundled into the published packages.

## Clients

TypeScript:

```bash
pnpm add @solana/know-your-quantum
```

Rust:

```bash
cargo add know-your-quantum-client
```

Both export the Codama-generated instruction builders, the `Record` account decoder and its PDA helper.

The TypeScript client also exports the post-quantum helpers: `deriveFromSecret`, `registrationMessage`, `signRegistration`, `getRegisterTransactions` (groups `Init`, the `Write`s and `Finalize` into as few v1 transactions as fit), `splitPayload` and `verifyRecord`. The pinned `@noble/post-quantum` is bundled into the package so key generation cannot change under a dependency update.

Rust verification lives in its own crate, `know-your-quantum-verifier`: `verify_record` and `registration_message`, with the RustCrypto `ml-dsa` and `slh-dsa` crates. It does not derive keys or register.

## CLI

Install from npm:

```sh
npm install -g @solana/know-your-quantum-cli
kyq register --scheme all --keypair ~/.config/solana/id.json --url devnet
kyq verify <address>
```

From a checkout, without installing:

```sh
just setup && just build-client
node cli/src/kyq.ts register --scheme all --keypair ~/.config/solana/id.json --url localhost
```

`register` derives the key, uploads it, checks the uploaded record verifies, then finalizes it; `--mnemonic` reads a recovery phrase from a hidden prompt instead. See [cli/README.md](cli/README.md). Ledger is not supported yet.

## CI

| Workflow       | Description                                                    |
| -------------- | -------------------------------------------------------------- |
| **Build**      | Compile the program and the TypeScript client, run its tests   |
| **Test**       | Rust unit, Rust integration and `kyq` end-to-end tests         |
| **Format**     | Rust and TypeScript formatting                                 |
| **Lint**       | Clippy and oxlint                                              |
| **IDL Check**  | Fail on drift between the program and the committed IDL        |
| **Security**   | `cargo audit` and `pnpm audit`                                 |
| **PR hygiene** | Linked issue, commit signatures, AI disclosure and attribution |

Publishing is manual. `Publish Rust Client`, `Publish TypeScript Client` and `Publish CLI` are `workflow_dispatch` only, gated on a green test run and a branch guard, default to a dry run, and authenticate to the registries over OIDC. `Release` deploys the program: `workflow_dispatch` from `main` only, it builds with `solana-verify` on a pinned image, reads the deployer keypair from Doppler over OIDC, and on devnet upgrades the program and uploads the IDL. On mainnet it only writes the buffers and prints one Squads transaction (verify PDA, IDL and upgrade) for the multisig to approve. It upgrades an existing program, so the first deploy on each cluster is manual.

## Security

Report vulnerabilities privately through the process in [SECURITY.md](SECURITY.md), not in a public issue.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Changelogs are kept per artifact: the [program](CHANGELOG.md), the [Rust client](clients/rust/CHANGELOG.md), and the [TypeScript client](clients/typescript/CHANGELOG.md).

## License

[MIT](LICENSE).

## Disclaimer

The content herein is provided for educational, informational, and entertainment purposes only, and does not constitute an offer to sell or a solicitation of an offer to buy any securities, options, futures, or other derivatives related to securities in any jurisdiction, nor should not be relied upon as advice to buy, sell or hold any of the foregoing. This content is intended to be general in nature and is not specific to you, the user or anyone else. You should not make any decision, financial, investment, trading or otherwise, based on any of the information presented without undertaking independent due diligence and consultation with a professional advisor. Solana Foundation Foundation and its agents, advisors, council members, officers and employees (the "Foundation Parties") make no representation or warranties, expressed or implied, as to the accuracy of the information herein and expressly disclaims any and all liability that may be based on such information or any errors or omissions therein. The Foundation Parties shall have no liability whatsoever, under contract, tort, trust or otherwise, to any person arising from or related to the content or any use of the information contained herein by you or any of your representatives.
