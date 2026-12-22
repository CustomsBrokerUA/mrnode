// @vitest-environment node
import { generateKeyPairSync, sign } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createRecoveryLaunchGate, matchesExpectedRuntimeUrl, recoveryLaunchPermitBytes,
    type RecoveryLaunchChallenge,
} from './runtime-launch-gate';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const scope = { installationId: 'qa', operationId: 'op', revision: 4, deploymentId: 'deploy', databaseId: 'target' };
const databaseUrl = 'postgresql://fake:invented@target.invalid/demo?sslmode=require&sslaccept=strict';
const permit = (challenge: RecoveryLaunchChallenge, expiresAt = Date.now() + 10_000, key = privateKey) =>
    ({ expiresAt, signature: sign(null, recoveryLaunchPermitBytes(challenge, expiresAt), key).toString('base64') });

afterEach(() => vi.useRealTimers());

describe('isolated recovery runtime launch barrier', () => {
    it('blocks every launch until a matching signed private release, then launches exactly once with the captured config', async () => {
        const runtimeEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test', DATABASE_URL: databaseUrl, MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS: '0' };
        const children: ChildProcess[] = [];
        const launch = vi.fn((env: Readonly<NodeJS.ProcessEnv>) => {
            const child = spawn(process.execPath, ['-e', 'console.log(JSON.stringify({bound:process.env.DATABASE_URL===process.argv[1],workersPaused:process.env.MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS==="1"}))', databaseUrl], {
                env: { ...env }, stdio: ['ignore', 'pipe', 'ignore'],
            });
            children.push(child);
            return child;
        });
        const gate = createRecoveryLaunchGate({ scope, runtimeEnv, operatorPublicKey: publicPem, launch });
        expect(matchesExpectedRuntimeUrl(gate.challenge, databaseUrl)).toBe(true);
        expect(matchesExpectedRuntimeUrl(gate.challenge, databaseUrl.replace('target.invalid', 'source.invalid'))).toBe(false);
        expect(JSON.stringify(gate.challenge)).not.toContain(databaseUrl);
        expect(gate.release({ expiresAt: Date.now() + 1000, signature: 'invalid' })).toBeNull();
        expect(gate.release(permit({ ...gate.challenge, revision: 3 }))).toBeNull();
        expect(gate.release(permit({ ...gate.challenge, deploymentId: 'old' }))).toBeNull();
        expect(gate.release(permit({ ...gate.challenge, databaseId: 'source' }))).toBeNull();
        expect(gate.release(permit({ ...gate.challenge, databaseBinding: '0'.repeat(64) }))).toBeNull();
        expect(children).toHaveLength(0);
        runtimeEnv.DATABASE_URL = 'postgresql://fake:invented@source.invalid/demo';
        const signed = permit(gate.challenge);
        const child = gate.release(signed)!;
        const data: Buffer[] = [];
        child.stdout!.on('data', buf => data.push(buf));
        expect((await once(child, 'close'))[0]).toBe(0);
        expect(JSON.parse(Buffer.concat(data).toString())).toEqual({ bound: true, workersPaused: true });
        expect(gate.release(signed)).toBeNull();
        expect(launch).toHaveBeenCalledTimes(1);
    });
    it('rejects a different operator key, nonce from another process, expired and long permits, and a stopped gate', () => {
        const launch = vi.fn(() => true);
        const input = { scope, runtimeEnv: { NODE_ENV: 'test' as const, DATABASE_URL: databaseUrl }, operatorPublicKey: publicPem, launch };
        const a = createRecoveryLaunchGate(input), b = createRecoveryLaunchGate(input);
        const other = generateKeyPairSync('ed25519').privateKey;
        expect(b.release(permit(a.challenge))).toBeNull();
        expect(b.release(permit(b.challenge, Date.now() + 1000, other))).toBeNull();
        expect(b.release(permit(b.challenge, Date.now() - 1))).toBeNull();
        expect(b.release(permit(b.challenge, Date.now() + 60_000))).toBeNull();
        b.stop();
        expect(b.release(permit(b.challenge))).toBeNull();
        expect(launch).not.toHaveBeenCalled();
    });
    it('closes the gate on expiry or a backwards clock and never replays an uncertain launch', () => {
        vi.useFakeTimers();
        const now = Date.now();
        const launch = vi.fn(() => { throw new Error('test launch failure'); });
        const input = { scope, runtimeEnv: { NODE_ENV: 'test' as const, DATABASE_URL: databaseUrl }, operatorPublicKey: publicPem, launch };
        const a = createRecoveryLaunchGate(input);
        vi.setSystemTime(now - 1000);
        expect(a.release(permit(a.challenge))).toBeNull();
        vi.setSystemTime(now + 16 * 60_000);
        expect(a.release(permit(a.challenge))).toBeNull();
        const b = createRecoveryLaunchGate(input);
        expect(() => b.release(permit(b.challenge))).toThrow('test launch failure');
        expect(b.release(permit(b.challenge))).toBeNull();
        expect(launch).toHaveBeenCalledTimes(1);
    });
    it('rejects incomplete scopes and non-Ed25519 keys', () => {
        const input = { scope, runtimeEnv: { NODE_ENV: 'test' as const, DATABASE_URL: databaseUrl }, operatorPublicKey: publicPem, launch: vi.fn() };
        expect(() => createRecoveryLaunchGate({ ...input, runtimeEnv: { NODE_ENV: 'test' } })).toThrow();
        expect(() => createRecoveryLaunchGate({ ...input, scope: { ...scope, revision: -1 } })).toThrow();
        expect(() => createRecoveryLaunchGate({ ...input, scope: { ...scope, deploymentId: '' } })).toThrow();
        expect(() => createRecoveryLaunchGate({ ...input, operatorPublicKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({type:'spki',format:'pem'}).toString() })).toThrow();
        expect(input.launch).not.toHaveBeenCalled();
    });
});
