import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { Surfnet } from '@solana/surfpool';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PROGRAM_ID = 'kyqg5nUcw7mZP8zR9omdRn4efvk9HsHkZFYJe51WPtn';
const TX_V1_FEATURE = 'txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL';
const KYQ = new URL('../dist/kyq.js', import.meta.url).pathname;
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
