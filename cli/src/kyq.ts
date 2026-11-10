#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import {
    address,
    appendTransactionMessageInstructions,
    createKeyPairSignerFromBytes,
    createKeyPairSignerFromPrivateKeyBytes,
    createSolanaRpc,
    createSolanaRpcSubscriptions,
    createTransactionMessage,
    estimateAndSetResourceLimitsFactory,
    estimateResourceLimitsFactory,
    fillTransactionMessageProvisoryResourceLimits,
    getAddressDecoder,
    getSignatureFromTransaction,
    type Instruction,
    type SignatureBytes,
    type TransactionPartialSigner,
    type TransactionSigner,
    pipe,
    sendAndConfirmTransactionFactory,
    setTransactionMessageFeePayerSigner,
    setTransactionMessageLifetimeUsingBlockhash,
    signTransactionMessageWithSigners,
} from '@solana/kit';
import {
    derivationMessage,
    deriveFromSecret,
    deriveFromSignature,
    fetchMaybeRecord,
    findRecordPda,
    getCloseInstruction,
    getRegisterTransactions,
    PUBLIC_KEY_LENGTH,
    SIGNATURE_LENGTH,
    Scheme,
    Status,
    verifyRecord,
    type Cluster,
    type PqKeypair,
} from '@solana/know-your-quantum';

const USAGE = `Usage:
  kyq register --scheme <ml-dsa|slh-dsa|all> <wallet> [--payer <file>] [--url <rpc>]
  kyq verify <address> [--url <rpc>]
  kyq close --scheme <ml-dsa|slh-dsa> <wallet> [--url <rpc>]

<wallet> is --keypair <file>, --mnemonic or --ledger.
--mnemonic prompts for the recovery phrase; it is never read from arguments.
--ledger signs on a Ledger running the Solana app.
Both derive at m/44'/501'/<account>'/0', --account defaulting to 0; --derivation-path overrides the whole path.
--url defaults to json_rpc_url in the Solana CLI config. Monikers: mainnet-beta, devnet, testnet, localhost.
--ws overrides the WebSocket URL, which defaults to the RPC URL with its port plus one.`;

const SCHEMES: Record<string, Scheme[]> = {
    'ml-dsa': [Scheme.MlDsa44],
    'slh-dsa': [Scheme.SlhDsaSha2Small128],
    all: [Scheme.MlDsa44, Scheme.SlhDsaSha2Small128],
};
const SCHEME_NAMES = { [Scheme.MlDsa44]: 'ml-dsa-44', [Scheme.SlhDsaSha2Small128]: 'slh-dsa-sha2-128s' };
const MONIKERS: Record<string, string> = {
    'mainnet-beta': 'https://api.mainnet-beta.solana.com',
    devnet: 'https://api.devnet.solana.com',
    testnet: 'https://api.testnet.solana.com',
    localhost: 'http://127.0.0.1:8899',
};

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        scheme: { type: 'string' },
        keypair: { type: 'string' },
        mnemonic: { type: 'boolean' },
        ledger: { type: 'boolean' },
        account: { type: 'string', default: '0' },
        'derivation-path': { type: 'string' },
        payer: { type: 'string' },
        url: { type: 'string' },
        ws: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
    },
});

function fail(message: string): never {
    console.error(`error: ${message}`);
    process.exit(1);
}

function rpcUrl(): string {
    if (values.url) return MONIKERS[values.url] ?? values.url;
    try {
        const config = readFileSync(`${homedir()}/.config/solana/cli/config.yml`, 'utf8');
        const url = config.match(/^json_rpc_url:\s*"?([^"\n]+)"?/m)?.[1];
        if (url) return url;
    } catch {}
    fail('no --url and no json_rpc_url in the Solana CLI config');
}

function wsUrl(http: string): string {
    const url = new URL(http);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    if (url.port) url.port = String(Number(url.port) + 1);
    return url.toString();
}

function prompt(question: string): Promise<string> {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput.bind(rl);
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = s =>
        write(s.startsWith(question) ? s : '');
    return new Promise(resolve =>
        rl.question(question, answer => {
            rl.close();
            process.stdout.write('\n');
            resolve(answer.trim().split(/\s+/).join(' '));
        }),
    );
}

function slip10(seed: Uint8Array, path: number[]): Uint8Array {
    let node = hmac(sha512, new TextEncoder().encode('ed25519 seed'), seed);
    for (const index of path) {
        const data = new Uint8Array(37);
        data.set(node.subarray(0, 32), 1);
        new DataView(data.buffer).setUint32(33, (index | 0x80000000) >>> 0);
        node = hmac(sha512, node.subarray(32), data);
    }
    return node.subarray(0, 32);
}

type Owner = { signer: TransactionSigner; derive: (cluster: Cluster, scheme: Scheme) => Promise<PqKeypair> };

function derivationPath(fallback: number[]): number[] {
    const path = values['derivation-path'];
    if (!path) return fallback;
    const parts = path.replace(/^m\//, '').split('/');
    if (!parts.every(part => /^\d+'$/.test(part)))
        fail("--derivation-path must be all hardened, like m/44'/501'/0'/0'");
    return parts.map(part => parseInt(part));
}

function fromSecret(secret: Uint8Array, signer: TransactionSigner): Owner {
    return { signer, derive: (cluster, scheme) => Promise.resolve(deriveFromSecret(secret, cluster, scheme)) };
}

type Device = { send(cla: number, ins: number, p1: number, p2: number, data: Buffer): Promise<Buffer> };

const LEDGER_ERRORS: Record<number, string> = {
    0x6808: 'enable blind signing in the Solana app settings on the Ledger',
    0x6985: 'rejected on the Ledger',
    0x6a80: 'the Ledger Solana app cannot parse this transaction: it does not support v1 transactions yet',
    0x6a81: 'the Ledger Solana app cannot parse this transaction: it does not support v1 transactions yet',
};

function speculos(url: string): Device {
    return {
        async send(cla, ins, p1, p2, data) {
            const apdu = Buffer.concat([Buffer.from([cla, ins, p1, p2, data.length]), data]);
            const response = await fetch(`${url}/apdu`, {
                method: 'POST',
                body: JSON.stringify({ data: apdu.toString('hex') }),
            });
            const out = Buffer.from(((await response.json()) as { data: string }).data, 'hex');
            const statusCode = out.readUInt16BE(out.length - 2);
            if (statusCode !== 0x9000)
                throw Object.assign(new Error(`Ledger status 0x${statusCode.toString(16)}`), { statusCode });
            return out;
        },
    };
}

async function ledger(): Promise<Owner> {
    const path = derivationPath([44, 501, Number(values.account), 0]);
    const encoded = Buffer.alloc(1 + 4 * path.length);
    encoded[0] = path.length;
    path.forEach((index, i) => encoded.writeUInt32BE((index | 0x80000000) >>> 0, 1 + 4 * i));
    const device: Device = process.env.KYQ_SPECULOS_URL
        ? speculos(process.env.KYQ_SPECULOS_URL)
        : await createRequire(import.meta.url)('@ledgerhq/hw-transport-node-hid-noevents').default.create();
    const exchange = async (ins: number, data: Buffer): Promise<Buffer> => {
        try {
            let p2 = 0;
            for (; data.length > 255; data = data.subarray(255), p2 |= 0x01)
                await device.send(0xe0, ins, 0x01, p2 | 0x02, data.subarray(0, 255));
            return (await device.send(0xe0, ins, 0x01, p2, data)).subarray(0, -2);
        } catch (error) {
            const reason = LEDGER_ERRORS[(error as { statusCode?: number }).statusCode ?? 0];
            throw reason ? new Error(reason) : error;
        }
    };
    const sign = async (ins: number, message: Uint8Array) =>
        new Uint8Array(await exchange(ins, Buffer.concat([Buffer.from([1]), encoded, message]))) as SignatureBytes;

    const pubkey = await device.send(0xe0, 0x05, 0x00, 0x00, encoded);
    const owner = getAddressDecoder().decode(pubkey.subarray(0, 32));
    const signer: TransactionPartialSigner = {
        address: owner,
        async signTransactions(transactions) {
            const signatures = [];
            for (const transaction of transactions)
                signatures.push({ [owner]: await sign(0x06, new Uint8Array(transaction.messageBytes)) });
            return signatures;
        },
    };
    let signature: Uint8Array | undefined;
    return {
        signer,
        async derive(cluster, scheme) {
            signature ??= await sign(0x07, derivationMessage(owner, cluster));
            return deriveFromSignature(signature, owner, cluster, scheme);
        },
    };
}

async function owner(): Promise<Owner> {
    if ([values.keypair, values.mnemonic, values.ledger].filter(Boolean).length > 1)
        fail('pass one of --keypair, --mnemonic or --ledger');
    if (values.keypair) {
        const bytes = Uint8Array.from(JSON.parse(readFileSync(values.keypair, 'utf8')));
        return fromSecret(bytes.slice(0, 32), await createKeyPairSignerFromBytes(bytes));
    }
    if (values.mnemonic) {
        const phrase = await prompt('Recovery phrase (hidden): ');
        if (!validateMnemonic(phrase, wordlist)) fail('invalid recovery phrase');
        const secret = slip10(mnemonicToSeedSync(phrase), derivationPath([44, 501, Number(values.account), 0]));
        return fromSecret(secret, await createKeyPairSignerFromPrivateKeyBytes(secret));
    }
    if (values.ledger) return await ledger();
    fail('pass --keypair <file>, --mnemonic or --ledger');
}

function schemes(): Scheme[] {
    return SCHEMES[values.scheme ?? ''] ?? fail('--scheme must be ml-dsa, slh-dsa or all');
}

const url = rpcUrl();
const rpc = createSolanaRpc(url);
const sendAndConfirm = sendAndConfirmTransactionFactory({
    rpc,
    rpcSubscriptions: createSolanaRpcSubscriptions(values.ws ?? wsUrl(url)),
});
const setResourceLimits = estimateAndSetResourceLimitsFactory(estimateResourceLimitsFactory({ rpc }));
const fingerprint = (bytes: Uint8Array) => bytesToHex(sha256(bytes)).slice(0, 16);

async function send(feePayer: TransactionSigner, instructions: Instruction[]): Promise<string> {
    const { value: blockhash } = await rpc.getLatestBlockhash().send();
    const message = pipe(
        createTransactionMessage({ version: 1 }),
        m => setTransactionMessageFeePayerSigner(feePayer, m),
        m => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
        m => appendTransactionMessageInstructions(instructions, m),
    );
    const transaction = await signTransactionMessageWithSigners(
        await setResourceLimits(fillTransactionMessageProvisoryResourceLimits(message)),
    );
    await sendAndConfirm(transaction as Parameters<typeof sendAndConfirm>[0], { commitment: 'confirmed' });
    return getSignatureFromTransaction(transaction);
}

async function cluster(): Promise<Cluster> {
    return { genesisHash: await rpc.getGenesisHash().send() };
}

async function register() {
    const scheme = schemes();
    const { signer, derive } = await owner();
    const payer = values.payer
        ? await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(values.payer, 'utf8'))))
        : signer;
    const context = await cluster();
    console.log(`owner ${signer.address}\ncluster ${context.genesisHash}`);

    for (const s of scheme) {
        const [pda] = await findRecordPda({ owner: signer.address, scheme: s });
        const existing = await fetchMaybeRecord(rpc, pda);
        const keypair = await derive(context, s);
        if (existing.exists && existing.data.status === Status.Finalized) {
            const result = verifyRecord(existing.data, context);
            const matches = result.valid && fingerprint(result.publicKey) === fingerprint(keypair.publicKey);
            console.log(
                matches
                    ? `${SCHEME_NAMES[s]}: already finalized at slot ${existing.data.slot}, derived key matches`
                    : `${SCHEME_NAMES[s]}: already finalized at slot ${existing.data.slot}, but the derived key DOES NOT MATCH the record`,
            );
            if (!matches) process.exitCode = 1;
            continue;
        }

        const transactions = await getRegisterTransactions({
            payer,
            owner: signer,
            keypair,
            cluster: context,
            init: !existing.exists,
        });
        const uploads = transactions.slice(0, -1);
        const rent = existing.exists
            ? 0n
            : await rpc
                  .getMinimumBalanceForRentExemption(BigInt(44 + PUBLIC_KEY_LENGTH[s] + SIGNATURE_LENGTH[s]))
                  .send();
        const fees = BigInt(transactions.length * (payer === signer ? 1 : 2) * 5000);
        const { value: balance } = await rpc.getBalance(payer.address).send();
        if (balance < rent + fees)
            fail(`${payer.address} has ${balance} lamports, needs about ${rent + fees}: fund it or pass --payer`);
        const payload = new Uint8Array(
            uploads.flat().flatMap(ix => (ix.data![0] === 1 ? [...ix.data!.subarray(3)] : [])),
        );

        console.log(
            `${SCHEME_NAMES[s]}: public key ${fingerprint(keypair.publicKey)}, ${uploads.length} transactions to upload`,
        );
        for (const [i, ix] of uploads.entries()) {
            console.log(`  ${i + 1}/${uploads.length} ${await send(payer, ix)}`);
        }

        const pending = await fetchMaybeRecord(rpc, pda);
        if (!pending.exists || !pending.data.payload.every((b, i) => b === payload[i]))
            fail('uploaded payload does not match, not finalizing');
        const check = verifyRecord({ ...pending.data, status: Status.Finalized }, context);
        if (!check.valid || fingerprint(check.publicKey) !== fingerprint(keypair.publicKey))
            fail('uploaded record does not verify, not finalizing');

        console.log(`  finalize ${await send(payer, transactions.at(-1)!)}`);
        const finalized = await fetchMaybeRecord(rpc, pda);
        if (!finalized.exists) fail('record disappeared');
        const result = verifyRecord(finalized.data, context);
        console.log(`  ${result.valid ? `finalized at slot ${result.slot}, verified` : `NOT VALID: ${result.reason}`}`);
    }
}

async function verify() {
    const target = address(positionals[1] ?? fail('verify needs an address'));
    const context = await cluster();
    let found = false;
    for (const s of SCHEMES.all) {
        const [pda] = await findRecordPda({ owner: target, scheme: s });
        const record = await fetchMaybeRecord(rpc, pda);
        if (!record.exists) {
            console.log(`${SCHEME_NAMES[s]}: no record`);
            continue;
        }
        found = true;
        const result = verifyRecord(record.data, context);
        console.log(
            result.valid
                ? `${SCHEME_NAMES[s]}: valid, finalized at slot ${result.slot}, public key ${fingerprint(result.publicKey)} (${pda})`
                : `${SCHEME_NAMES[s]}: not valid: ${result.reason} (${pda})`,
        );
    }
    if (!found) process.exitCode = 1;
}

async function close() {
    const [scheme] = schemes();
    if (values.scheme === 'all') fail('close one scheme at a time');
    const { signer } = await owner();
    const [record] = await findRecordPda({ owner: signer.address, scheme });
    const existing = await fetchMaybeRecord(rpc, record);
    if (!existing.exists) fail(`no ${SCHEME_NAMES[scheme]} record for ${signer.address}`);
    if (existing.data.status === Status.Finalized) fail('finalized records can never be closed');
    console.log(
        `closed ${await send(signer, [getCloseInstruction({ owner: signer, record, destination: signer.address })])}`,
    );
}

const commands: Record<string, () => Promise<void>> = { register, verify, close };
const command = commands[positionals[0] ?? ''];
if (values.help || !command) {
    console.log(USAGE);
    process.exit(values.help ? 0 : 1);
}
try {
    await command();
} catch (error) {
    const cause = (error as { cause?: Error }).cause;
    fail(cause ? `${(error as Error).message}: ${cause.message}` : (error as Error).message);
}
process.exit(process.exitCode ?? 0);
