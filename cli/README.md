# kyq

Command-line tool to register a post-quantum key for a Solana address, and to verify registrations.

```sh
npm install -g @solana/know-your-quantum-cli
kyq register --scheme all --keypair ~/.config/solana/id.json --url devnet
kyq register --scheme ml-dsa --mnemonic --account 0      # prompts for the recovery phrase
kyq register --scheme all --ledger --account 0           # signs on a Ledger
kyq verify <address>
kyq close --scheme slh-dsa --keypair <file>              # pending records only
```

From a checkout, run the source with `node cli/src/kyq.ts` after `just build-client`, or the published bundle with `node cli/dist/kyq.js` after `just build-cli`. The bundle includes every dependency except the Ledger USB transport, which needs the native `node-hid` module.

`register` derives the post-quantum keypair from the wallet's Ed25519 signature over a fixed derivation message, made locally with the keypair or recovery phrase or on the Ledger, signs the registration message, uploads the public key and signature in as few v1 transactions as fit, checks that the uploaded record verifies, then finalizes it. An interrupted upload resumes where the record was left pending; finalized records are not uploaded again: `register` re-derives the key and reports whether it matches the record, which checks that the wallet can still recover it.

The recovery phrase is read from a hidden prompt and derived at `m/44'/501'/<account>'/0'`, the path Phantom, Solflare and Backpack use. `--url` defaults to `json_rpc_url` from the Solana CLI config.

`--ledger` uses the Solana app on a connected Ledger, at the same `m/44'/501'/<account>'/0'`. Wallets differ on Ledger paths (some use `m/44'/501'/<account>'`), so check that the `owner` address `kyq` prints is your wallet, and pass `--derivation-path` if it is not. The device first shows the derivation message to sign, then each transaction. Blind signing has to be enabled in the Solana app settings, because the app cannot decode Know Your Quantum instructions. `--derivation-path` overrides the path for `--mnemonic` or `--ledger`, for example `m/44'/501'/0'`.

The Ledger Solana app does not support v1 transactions yet: it signs the derivation message, so `register --ledger` derives and prints the key, but the first transaction fails with "does not support v1 transactions yet". Registering from a Ledger works once the app adds v1 support.
