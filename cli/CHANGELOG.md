# Changelog: @solana/know-your-quantum-cli

Versioned by `cli-vX.Y.Z` git tags. Versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `kyq register`, `kyq verify` and `kyq close`: derive, register and verify post-quantum keys from a keypair file or a recovery phrase, with v1 transactions.
- `register` re-derives the key of a finalized record and reports whether it matches, and checks the payer balance before uploading.
- `--ledger` signs with the Solana app on a Ledger, at `m/44'/501'/<account>'/0'` like `--mnemonic`. The app does not sign v1 transactions yet, so registration from a Ledger fails until it does.
- `--derivation-path` overrides the derivation path of `--mnemonic` and `--ledger`.
- Published as a single bundle with every dependency inlined except the Ledger USB transport.
