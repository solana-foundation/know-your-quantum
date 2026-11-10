# Changelog: know-your-quantum-verifier

Versioned by `verifier-vX.Y.Z` git tags. Versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `registration_message`, `split_payload`, `verify_signature` and `verify_record`: off-chain verification of a finalized record. Verifies ML-DSA-44 and SLH-DSA-SHA2-128s signatures (pure mode, empty context) with the RustCrypto `ml-dsa` and `slh-dsa` crates.
