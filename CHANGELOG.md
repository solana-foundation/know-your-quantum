# Changelog: Know Your Quantum program

On-chain program `kyqg5nUcw7mZP8zR9omdRn4efvk9HsHkZFYJe51WPtn`, versioned by `program-vX.Y.Z` git tags.
SDK client changelogs are tracked separately: [`clients/typescript`](clients/typescript/CHANGELOG.md) and [`clients/rust`](clients/rust/CHANGELOG.md).

Versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

_Not yet deployed._

### Added

- `Init`, `Write`, `Finalize` and `Close` instructions: an Ed25519 wallet stores a future post-quantum public key and that key's signature over the wallet address in a `Record` PDA `["pq", owner, [scheme]]`, uploaded in chunks and frozen by `Finalize` with the finalization slot. Pending records can be closed; finalized records never change.
- Two signature schemes: ML-DSA-44 (FIPS 204, lattice) and SLH-DSA-SHA2-128s (FIPS 205, hash-based).
- The IDL is generated from the program source with Codama derive macros and committed under `idl/`.
- `just` is the single task runner for build, test, lint, format and client generation.
- CI gates on every pull request: build, integration tests, formatting, clippy, IDL drift, a `kyq` end-to-end test, `cargo audit` and `pnpm audit`.
