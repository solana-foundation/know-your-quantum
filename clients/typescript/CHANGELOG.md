# Changelog: @solana/know-your-quantum

Versioned by `ts-client-vX.Y.Z` git tags. Versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `derivationMessage`, `deriveFromSignature` and `deriveFromSecret`: derive an ML-DSA-44 or SLH-DSA-SHA2-128s keypair with HKDF-SHA512 from the owner's Ed25519 signature over a fixed message in the `@solana/kit` v0 off-chain envelope, bound to the cluster, program, owner and scheme. `deriveFromSecret` signs that message itself, so a keypair file and a Ledger with the same key derive the same keys.
- `registrationMessage`, `signRegistration`, `getRegisterTransactions`: build the `Init`, `Write` and `Finalize` instructions with the post-quantum signature, packed into as few v1 transactions as fit.
- `verifyRecord` and `splitPayload`: off-chain verification of a finalized record.
- `@noble/post-quantum` is pinned at 0.7.1 and bundled, because key generation must stay byte-identical forever.
