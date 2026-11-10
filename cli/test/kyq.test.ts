import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { mnemonicToSeedSync } from '@scure/bip39';
import { deriveFromSecret, ownerFromSecret, Scheme } from '@solana/know-your-quantum';
import { Surfnet } from '@solana/surfpool';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PROGRAM_ID = 'kyqg5nUcw7mZP8zR9omdRn4efvk9HsHkZFYJe51WPtn';
const TX_V1_FEATURE = 'txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL';
const KYQ = new URL('../dist/kyq.js', import.meta.url).pathname;
const SPECULOS_HOOK = new URL('./speculos.cjs', import.meta.url).pathname;
const PROGRAM_SO = new URL('../../target/deploy/know_your_quantum.so', import.meta.url).pathname;

let surfnet: Surfnet;
let work: string;

function wallet(name: string, lamports = 0): { file: string; address: string } {
    const { publicKey, secretKey } = Surfnet.newKeypair();
    const file = join(work, `${name}.json`);
    writeFileSync(file, JSON.stringify(secretKey));
    if (lamports) surfnet.fundSol(publicKey, lamports);
    return { file, address: publicKey };
}

async function kyq(...args: string[]): Promise<string> {
    const { stdout } = await promisify(execFile)('node', [
        ...(SPECULOS ? ['--require', SPECULOS_HOOK] : []),
        KYQ,
        ...args,
        '--url',
        surfnet.rpcUrl,
        '--ws',
        surfnet.wsUrl,
    ]);
    return stdout;
}

async function kyqFails(...args: string[]): Promise<string> {
    const error = await kyq(...args).then(
        () => expect.unreachable(`kyq ${args.join(' ')} succeeded`),
        (e: { stdout: string; stderr: string }) => e,
    );
    return error.stdout + error.stderr;
}

const count = (text: string, pattern: RegExp) => text.match(new RegExp(pattern, 'g'))?.length ?? 0;

beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'kyq-'));
    surfnet = Surfnet.startWithConfig({ offline: true, enableFeatures: [TX_V1_FEATURE] });
    surfnet.deploy({ programId: PROGRAM_ID, soPath: PROGRAM_SO });
});

afterAll(() => {
    surfnet?.stop();
    rmSync(work, { recursive: true, force: true });
});

describe('kyq', () => {
    it('registers, verifies and re-derives both schemes', async () => {
        const owner = wallet('owner', 10_000_000_000);

        const registered = await kyq('register', '--scheme', 'all', '--keypair', owner.file);
        expect(count(registered, /finalized at slot \d+, verified/)).toBe(2);

        expect(count(await kyq('verify', owner.address), /: valid, finalized at slot/)).toBe(2);
        expect(count(await kyq('register', '--scheme', 'all', '--keypair', owner.file), /derived key matches/)).toBe(2);
        expect(await kyqFails('close', '--scheme', 'ml-dsa', '--keypair', owner.file)).toContain(
            'finalized records can never be closed',
        );
    });

    it('refuses to register from an unfunded wallet', async () => {
        expect(await kyqFails('register', '--scheme', 'ml-dsa', '--keypair', wallet('unfunded').file)).toContain(
            'fund it or pass --payer',
        );
    });

    it('rejects an address with no records', async () => {
        await kyqFails('verify', PROGRAM_ID);
    });
});

const SPECULOS = process.env.KYQ_SPECULOS_URL;
const SPECULOS_SEED =
    'glory promote mansion idle axis finger extra february uncover one trip resource lawn turtle enact monster seven myth punch hobby comfort wild raise skin';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function screen(): Promise<string> {
    const { events } = (await (await fetch(`${SPECULOS}/events?currentscreenonly=true`)).json()) as {
        events: { text: string }[];
    };
    return events.map(event => event.text).join(' | ');
}

async function press(button: 'left' | 'right' | 'both'): Promise<void> {
    await fetch(`${SPECULOS}/button/${button}`, {
        method: 'POST',
        body: JSON.stringify({ action: 'press-and-release' }),
    });
    await sleep(300);
}

async function pressUntil(button: 'left' | 'right' | 'both', target: RegExp): Promise<string> {
    for (let i = 0; i < 10; i++) {
        const text = await screen();
        if (target.test(text)) return text;
        await press(button);
    }
    throw new Error(`Speculos never showed ${target}, last screen: ${await screen()}`);
}

async function approving<T>(run: Promise<T>): Promise<T> {
    let done = false;
    const finish = () => (done = true);
    run.then(finish, finish);
    while (!done) {
        await sleep(300);
        const text = await screen();
        if (/app is ready|^App settings|^App info|^Quit app|signed|rejected/.test(text)) continue;
        await press(/press both|^Accept risk|^Sign message|^Sign transaction|^Approve/i.test(text) ? 'both' : 'right');
    }
    return await run;
}

function speculosSecret(): Uint8Array {
    let node = hmac(sha512, new TextEncoder().encode('ed25519 seed'), mnemonicToSeedSync(SPECULOS_SEED));
    for (const index of [44, 501, 0, 0]) {
        const data = new Uint8Array(37);
        data.set(node.subarray(0, 32), 1);
        new DataView(data.buffer).setUint32(33, (index | 0x80000000) >>> 0);
        node = hmac(sha512, node.subarray(32), data);
    }
    return node.subarray(0, 32);
}

describe.skipIf(!SPECULOS)('kyq --ledger', () => {
    const secret = speculosSecret();
    const owner = ownerFromSecret(secret);

    beforeAll(async () => {
        await pressUntil('right', /^App settings/);
        await press('both');
        await pressUntil('both', /^Blind signing.*Enabled/);
        await pressUntil('right', /^Back/);
        await press('both');
        await pressUntil('left', /app is ready/);
        surfnet.fundSol(owner, 10_000_000_000);
    });

    it('derives the same keys on the Ledger as from its recovery phrase', async () => {
        const { result } = (await (
            await fetch(surfnet.rpcUrl, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }),
            })
        ).json()) as { result: string };
        for (const [name, scheme] of [
            ['ml-dsa', Scheme.MlDsa44],
            ['slh-dsa', Scheme.SlhDsaSha2Small128],
        ] as const) {
            const expected = bytesToHex(sha256(deriveFromSecret(secret, { genesisHash: result }, scheme).publicKey));
            const output = await approving(
                kyq('register', '--scheme', name, '--ledger').catch(
                    (e: { stdout: string; stderr: string }) => e.stdout + e.stderr,
                ),
            );
            expect(output).toContain(`owner ${owner}`);
            expect(output).toContain(`public key ${expected.slice(0, 16)}`);
        }
    });

    it('registers both schemes from the Ledger', async () => {
        const registered = await approving(kyq('register', '--scheme', 'all', '--ledger'));
        expect(count(registered, /finalized at slot \d+, verified/)).toBe(2);
        expect(count(await kyq('verify', owner), /: valid, finalized at slot/)).toBe(2);
    });
});
