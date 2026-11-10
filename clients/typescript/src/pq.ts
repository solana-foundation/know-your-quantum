import { ed25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import {
    type Address,
    appendTransactionMessageInstructions,
    type Blockhash,
    createTransactionMessage,
    fillTransactionMessageProvisoryResourceLimits,
    getAddressDecoder,
    getAddressEncoder,
    getBase58Encoder,
    getOffchainMessageV0Encoder,
    type Instruction,
    isTransactionMessageWithinSizeLimit,
    offchainMessageApplicationDomain,
    offchainMessageContentRestrictedAsciiOf1232BytesMax,
    pipe,
    type ReadonlyUint8Array,
    setTransactionMessageFeePayerSigner,
    setTransactionMessageLifetimeUsingBlockhash,
    type TransactionSigner,
} from '@solana/kit';

import {
    getFinalizeInstruction,
    getInitInstructionAsync,
    getWriteInstruction,
    KNOW_YOUR_QUANTUM_PROGRAM_ADDRESS,
    type Record,
    Scheme,
    Status,
} from './generated';

export const DOMAIN = 'know-your-quantum/v1';
export const MAINNET_GENESIS_HASH = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

const ALGORITHMS = { [Scheme.MlDsa44]: ml_dsa44, [Scheme.SlhDsaSha2Small128]: slh_dsa_sha2_128s };

export const PUBLIC_KEY_LENGTH = { [Scheme.MlDsa44]: 1312, [Scheme.SlhDsaSha2Small128]: 32 };
export const SIGNATURE_LENGTH = { [Scheme.MlDsa44]: 2420, [Scheme.SlhDsaSha2Small128]: 7856 };

export type PqKeypair = { scheme: Scheme; publicKey: Uint8Array; secretKey: Uint8Array };

export type Cluster = { genesisHash: string; programId?: Address };

const encoder = new TextEncoder();
const addressBytes = (address: Address) => new Uint8Array(getAddressEncoder().encode(address));

function hash32(base58: string): Uint8Array {
    const bytes = new Uint8Array(getBase58Encoder().encode(base58));
    if (bytes.length !== 32) throw new Error(`genesis hash must be 32 bytes, got ${bytes.length}`);
    return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((offset, p) => (out.set(p, offset), offset + p.length), 0);
    return out;
}

function context(
    { genesisHash, programId = KNOW_YOUR_QUANTUM_PROGRAM_ADDRESS }: Cluster,
    owner: Address,
    scheme: Scheme,
) {
    return concat(hash32(genesisHash), addressBytes(programId), addressBytes(owner), new Uint8Array([scheme]));
}

function keygen(ikm: Uint8Array, info: Uint8Array, scheme: Scheme): PqKeypair {
    const algorithm = ALGORITHMS[scheme];
    if (!algorithm) throw new Error(`unknown scheme ${scheme}`);
    const seed = hkdf(sha512, ikm, encoder.encode(DOMAIN), info, algorithm.lengths.seed!);
    return { scheme, ...algorithm.keygen(seed) };
}

export function ownerFromSecret(secret: Uint8Array): Address {
    if (secret.length !== 32) throw new Error('Ed25519 secret must be 32 bytes');
    return getAddressDecoder().decode(ed25519.getPublicKey(secret));
}

export function derivationMessage(
    owner: Address,
    { genesisHash, programId = KNOW_YOUR_QUANTUM_PROGRAM_ADDRESS }: Cluster,
): Uint8Array {
    const text =
        'know-your-quantum key derivation v1. ' +
        'NEVER sign this in a browser or wallet app: it gives away your post-quantum recovery key. ' +
        `Address: ${owner}. Program: ${programId}. Cluster: ${genesisHash}.`;
    return new Uint8Array(
        getOffchainMessageV0Encoder().encode({
            version: 0,
            applicationDomain: offchainMessageApplicationDomain(programId),
            content: offchainMessageContentRestrictedAsciiOf1232BytesMax(text),
            requiredSignatories: [{ address: owner }],
        }),
    );
}

export function deriveFromSignature(
    signature: Uint8Array,
    owner: Address,
    cluster: Cluster,
    scheme: Scheme,
): PqKeypair {
    if (signature.length !== 64 || !ed25519.verify(signature, derivationMessage(owner, cluster), addressBytes(owner))) {
        throw new Error('signature does not verify over the derivation message for this owner');
    }
    return keygen(signature, context(cluster, owner, scheme), scheme);
}

export function deriveFromSecret(secret: Uint8Array, cluster: Cluster, scheme: Scheme): PqKeypair {
    const owner = ownerFromSecret(secret);
    return deriveFromSignature(ed25519.sign(derivationMessage(owner, cluster), secret), owner, cluster, scheme);
}

export function generateRandomKeypair(scheme: Scheme): PqKeypair & { seed: Uint8Array } {
    const algorithm = ALGORITHMS[scheme];
    const seed = crypto.getRandomValues(new Uint8Array(algorithm.lengths.seed!));
    return { scheme, seed, ...algorithm.keygen(seed) };
}

export function registrationMessage(owner: Address, cluster: Cluster, scheme: Scheme): Uint8Array {
    return concat(encoder.encode(DOMAIN), context(cluster, owner, scheme));
}

export function signRegistration(keypair: PqKeypair, owner: Address, cluster: Cluster): Uint8Array {
    const signature = ALGORITHMS[keypair.scheme].sign(
        registrationMessage(owner, cluster, keypair.scheme),
        keypair.secretKey,
    );
    if (signature.length !== SIGNATURE_LENGTH[keypair.scheme]) throw new Error('unexpected signature length');
    return signature;
}

export function splitPayload(scheme: Scheme, payload: ReadonlyUint8Array) {
    const publicKeyLength = PUBLIC_KEY_LENGTH[scheme];
    if (payload.length !== publicKeyLength + SIGNATURE_LENGTH[scheme])
        throw new Error('payload length does not match scheme');
    return {
        publicKey: new Uint8Array(payload.slice(0, publicKeyLength)),
        signature: new Uint8Array(payload.slice(publicKeyLength)),
    };
}

export type Verification = { valid: true; publicKey: Uint8Array; slot: bigint } | { valid: false; reason: string };

export function verifyRecord(record: Record, cluster: Cluster): Verification {
    if (record.status !== Status.Finalized) return { valid: false, reason: 'record is not finalized' };
    const algorithm = ALGORITHMS[record.scheme];
    if (!algorithm) return { valid: false, reason: `unknown scheme ${record.scheme}` };
    const { publicKey, signature } = splitPayload(record.scheme, record.payload);
    let ok = false;
    try {
        ok = algorithm.verify(signature, registrationMessage(record.owner, cluster, record.scheme), publicKey);
    } catch {
        ok = false;
    }
    return ok
        ? { valid: true, publicKey, slot: record.slot }
        : { valid: false, reason: 'post-quantum signature does not verify' };
}

const SIZING_LIFETIME = { blockhash: '11111111111111111111111111111111' as Blockhash, lastValidBlockHeight: 0n };

export async function getRegisterTransactions(input: {
    payer: TransactionSigner;
    owner: TransactionSigner;
    keypair: PqKeypair;
    cluster: Cluster;
    init?: boolean;
}): Promise<Instruction[][]> {
    const { payer, owner, keypair, cluster, init = true } = input;
    const programAddress = cluster.programId ?? KNOW_YOUR_QUANTUM_PROGRAM_ADDRESS;
    const payload = concat(keypair.publicKey, signRegistration(keypair, owner.address, cluster));
    const initInstruction = await getInitInstructionAsync({ payer, owner, scheme: keypair.scheme }, { programAddress });
    const record = initInstruction.accounts[2].address;
    const write = (offset: number, length: number) =>
        getWriteInstruction(
            { owner, record, offset, bytes: payload.subarray(offset, offset + length) },
            { programAddress },
        );
    const fits = (instructions: Instruction[]) =>
        isTransactionMessageWithinSizeLimit(
            pipe(
                createTransactionMessage({ version: 1 }),
                m => setTransactionMessageFeePayerSigner(payer, m),
                m => setTransactionMessageLifetimeUsingBlockhash(SIZING_LIFETIME, m),
                m => appendTransactionMessageInstructions(instructions, m),
                fillTransactionMessageProvisoryResourceLimits,
            ),
        );

    const transactions: Instruction[][] = [];
    let first: Instruction[] = init ? [initInstruction] : [];
    for (let offset = 0; offset < payload.length;) {
        let [low, high] = [0, payload.length - offset];
        while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            if (fits([...first, write(offset, mid)])) low = mid;
            else high = mid - 1;
        }
        if (low === 0) throw new Error('a write does not fit in one transaction');
        transactions.push([...first, write(offset, low)]);
        first = [];
        offset += low;
    }
    return [...transactions, [getFinalizeInstruction({ owner, record }, { programAddress })]];
}
