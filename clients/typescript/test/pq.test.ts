import { readFileSync } from 'node:fs';

import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
    type Address,
    appendTransactionMessageInstructions,
    type Blockhash,
    createNoopSigner,
    createTransactionMessage,
    fillTransactionMessageProvisoryResourceLimits,
    generateKeyPairSigner,
    getAddressEncoder,
    getTransactionMessageSize,
    type Instruction,
    pipe,
    setTransactionMessageFeePayerSigner,
    setTransactionMessageLifetimeUsingBlockhash,
    type TransactionSigner,
} from '@solana/kit';
import { describe, expect, it } from 'vitest';

import {
    deriveFromSecret,
    deriveFromSignature,
    derivationMessage,
    findRecordPda,
    getRegisterTransactions,
    KNOW_YOUR_QUANTUM_PROGRAM_ADDRESS,
    MAINNET_GENESIS_HASH,
    ownerFromSecret,
    type Record,
    registrationMessage,
    Scheme,
    signRegistration,
    Status,
    verifyRecord,
} from '../src';

const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const OWNER = ownerFromSecret(SECRET);
const MAINNET = { genesisHash: MAINNET_GENESIS_HASH };
const DEVNET = { genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' };
const fingerprint = (bytes: Uint8Array) => bytesToHex(sha256(bytes)).slice(0, 16);

function record(
    owner: Address,
    scheme: Scheme,
    publicKey: Uint8Array,
    signature: Uint8Array,
    status = Status.Finalized,
): Record {
    return {
        discriminator: 1,
        scheme,
        bump: 255,
        status,
        slot: 42n,
        owner,
        payload: new Uint8Array([...publicKey, ...signature]),
    };
}

describe('deriveFromSecret', () => {
    it('matches the frozen test vectors', () => {
        expect(OWNER).toBe('9C6hybhQ6Aycep9jaUnP6uL9ZYvDjUp1aSkFWPUFJtpj');
        expect(fingerprint(deriveFromSecret(SECRET, MAINNET, Scheme.MlDsa44).publicKey)).toBe('1e4ab0866b8269d0');
        expect(fingerprint(deriveFromSecret(SECRET, MAINNET, Scheme.SlhDsaSha2Small128).publicKey)).toBe(
            'f9bed672f99dd30e',
        );
    });

    it('gives independent keys per scheme and per cluster', () => {
        const mainnet = deriveFromSecret(SECRET, MAINNET, Scheme.MlDsa44).publicKey;
        expect(deriveFromSecret(SECRET, MAINNET, Scheme.MlDsa44).publicKey).toEqual(mainnet);
        expect(deriveFromSecret(SECRET, DEVNET, Scheme.MlDsa44).publicKey).not.toEqual(mainnet);
    });
});

describe('deriveFromSignature', () => {
    const message = derivationMessage(OWNER, MAINNET);
    const address = (a: Address) => new Uint8Array(getAddressEncoder().encode(a));

    it('wraps the text in the standard v0 off-chain envelope', () => {
        expect(message[0]).toBe(0xff);
        expect(new TextDecoder().decode(message.subarray(1, 16))).toBe('solana offchain');
        expect(message[16]).toBe(0);
        expect(message.subarray(17, 49)).toEqual(address(KNOW_YOUR_QUANTUM_PROGRAM_ADDRESS));
        expect([...message.subarray(49, 51)]).toEqual([0, 1]);
        expect(message.subarray(51, 83)).toEqual(address(OWNER));
        expect(message[83] | (message[84] << 8)).toBe(message.length - 85);
    });

    it('derives the same keys as the secret, so a Ledger and its recovery phrase agree', () => {
        const keypair = deriveFromSignature(ed25519.sign(message, SECRET), OWNER, MAINNET, Scheme.MlDsa44);
        expect(keypair.publicKey).toEqual(deriveFromSecret(SECRET, MAINNET, Scheme.MlDsa44).publicKey);
    });

    it('rejects a signature over other bytes', () => {
        const forged = ed25519.sign(derivationMessage(OWNER, DEVNET), SECRET);
        expect(() => deriveFromSignature(forged, OWNER, MAINNET, Scheme.MlDsa44)).toThrow('does not verify');
    });
});

describe('verifyRecord', () => {
    for (const scheme of [Scheme.MlDsa44, Scheme.SlhDsaSha2Small128]) {
        it(`accepts a registration and rejects it out of context (scheme ${scheme})`, () => {
            const keypair = deriveFromSecret(SECRET, MAINNET, scheme);
            const signature = signRegistration(keypair, OWNER, MAINNET);
            const other = ownerFromSecret(new Uint8Array(32).fill(9));

            expect(verifyRecord(record(OWNER, scheme, keypair.publicKey, signature), MAINNET)).toMatchObject({
                valid: true,
                slot: 42n,
            });
            expect(verifyRecord(record(OWNER, scheme, keypair.publicKey, signature), DEVNET).valid).toBe(false);
            expect(verifyRecord(record(other, scheme, keypair.publicKey, signature), MAINNET).valid).toBe(false);
            expect(verifyRecord(record(OWNER, scheme, keypair.publicKey, signature, Status.Pending), MAINNET)).toEqual({
                valid: false,
                reason: 'record is not finalized',
            });
        }, 60_000);
    }

    it('accepts the vectors the Rust verifier tests against', () => {
        for (const [scheme, file] of [
            [Scheme.MlDsa44, 'ml_dsa_44.bin'],
            [Scheme.SlhDsaSha2Small128, 'slh_dsa_sha2_128s.bin'],
        ] as const) {
            const payload = readFileSync(new URL(`../../../verifier/tests/vectors/${file}`, import.meta.url));
            const { publicKey } = deriveFromSecret(SECRET, MAINNET, scheme);
            const signature = new Uint8Array(payload.subarray(publicKey.length));
            expect(new Uint8Array(payload.subarray(0, publicKey.length))).toEqual(publicKey);
            expect(verifyRecord(record(OWNER, scheme, publicKey, signature), MAINNET).valid).toBe(true);
        }
    });

    it('commits to the program, cluster, owner and scheme', () => {
        const message = registrationMessage(OWNER, MAINNET, Scheme.SlhDsaSha2Small128);
        expect(new TextDecoder().decode(message.subarray(0, 20))).toBe('know-your-quantum/v1');
        expect(message.length).toBe(20 + 32 + 32 + 32 + 1);
        expect(message.subarray(84, 116)).toEqual(new Uint8Array(getAddressEncoder().encode(OWNER)));
        expect(message.at(-1)).toBe(Scheme.SlhDsaSha2Small128);
    });
});

describe('getRegisterTransactions', () => {
    const sizes = (transactions: Instruction[][], payer: TransactionSigner) =>
        transactions.map(instructions =>
            getTransactionMessageSize(
                pipe(
                    createTransactionMessage({ version: 1 }),
                    m => setTransactionMessageFeePayerSigner(payer, m),
                    m =>
                        setTransactionMessageLifetimeUsingBlockhash(
                            { blockhash: '11111111111111111111111111111111' as Blockhash, lastValidBlockHeight: 0n },
                            m,
                        ),
                    m => appendTransactionMessageInstructions(instructions, m),
                    fillTransactionMessageProvisoryResourceLimits,
                ),
            ),
        );

    it('fills v1 transactions up to 4096 bytes, then finalizes alone', async () => {
        const payer = await generateKeyPairSigner();
        const owner = createNoopSigner(OWNER);
        const keypair = deriveFromSecret(SECRET, MAINNET, Scheme.SlhDsaSha2Small128);
        const transactions = await getRegisterTransactions({ payer, owner, keypair, cluster: MAINNET });
        const [pda] = await findRecordPda({ owner: OWNER, scheme: Scheme.SlhDsaSha2Small128 });

        expect(transactions[0][0].data).toEqual(new Uint8Array([0, Scheme.SlhDsaSha2Small128]));
        expect(transactions[0][0].accounts![2].address).toBe(pda);
        expect(transactions.at(-1)).toEqual([expect.objectContaining({ data: new Uint8Array([2]) })]);
        const writes = transactions.flat().filter(ix => ix.data![0] === 1);
        expect(writes).toHaveLength(transactions.length - 1);

        const uploads = sizes(transactions.slice(0, -1), payer);
        expect(Math.max(...uploads)).toBeLessThanOrEqual(4096);
        expect(Math.min(...uploads.slice(0, -1))).toBeGreaterThan(4094);

        const payload = new Uint8Array(writes.flatMap(ix => [...ix.data!.subarray(3)]));
        expect(writes.map(ix => ix.data![1] | (ix.data![2] << 8))).toEqual(
            writes.map((_, i) => writes.slice(0, i).reduce((n, ix) => n + ix.data!.length - 3, 0)),
        );
        expect(payload.subarray(0, 32)).toEqual(keypair.publicKey);
        expect(
            verifyRecord(record(OWNER, Scheme.SlhDsaSha2Small128, keypair.publicKey, payload.subarray(32)), MAINNET)
                .valid,
        ).toBe(true);
    }, 60_000);

    it('skips Init when resuming a pending record', async () => {
        const payer = await generateKeyPairSigner();
        const keypair = deriveFromSecret(SECRET, MAINNET, Scheme.MlDsa44);
        const transactions = await getRegisterTransactions({
            payer,
            owner: createNoopSigner(OWNER),
            keypair,
            cluster: MAINNET,
            init: false,
        });
        expect(transactions.flat().map(ix => ix.data![0])).toEqual([...transactions.slice(1).map(() => 1), 2]);
    });
});
