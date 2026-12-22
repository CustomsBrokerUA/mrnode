import 'server-only';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export type RecoveryLaunchScope = {
    installationId: string;
    operationId: string;
    revision: number;
    deploymentId: string;
    databaseId: string;
    authSecretFingerprint?:string; // Emergency only, bound to exact captured process config
};
export type RecoveryLaunchChallenge = Readonly<RecoveryLaunchScope & {
    nonce: string;
    databaseBinding: string;
}>;
export type RecoveryLaunchPermit = {
    expiresAt: number;
    signature: string;
};

const domain = 'MRNODE_RECOVERY_LAUNCH_V1';
export const recoveryAuthSecretFingerprint=(secret:string)=>createHash('sha256').update(secret,'utf8').digest('hex');
const maxPermitAgeMs = 30_000;
const maxGateAgeMs = 15 * 60_000;
const validId = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

export function runtimeBindingForNonce(nonce: string, databaseUrl: string): string {
    return createHash('sha256').update(JSON.stringify([domain, nonce, databaseUrl])).digest('hex');
}

/** Operator computes this privately using its independently provisioned, exact
 * runtime URL, not the value presented by the waiting process. Never publish
 * the challenge, URL, hash or signature in a public health response or log. */
export function matchesExpectedRuntimeUrl(challenge: RecoveryLaunchChallenge, expectedUrl: string): boolean {
    return typeof expectedUrl === 'string' && !!expectedUrl &&
        /^[a-f0-9]{64}$/.test(challenge.nonce) &&
        runtimeBindingForNonce(challenge.nonce, expectedUrl) === challenge.databaseBinding;
}

/** Canonical domain-separated bytes for a short-lived Ed25519 release permit.
 * Signing must happen in the independent operator, after it has verified the
 * current claim, live deployment, exclusive physical endpoint, both fences,
 * all old processes stopped and the authorized opening step. This helper
 * neither asserts those conditions nor signs a permit. */
export function recoveryLaunchPermitBytes(challenge: RecoveryLaunchChallenge, expiresAt: number): Buffer {
    return Buffer.from(JSON.stringify([challenge.authSecretFingerprint?'MRNODE_EMERGENCY_RECOVERY_LAUNCH_V1':domain, challenge.installationId,
        challenge.operationId, challenge.revision, challenge.deploymentId,
        challenge.databaseId, challenge.nonce, challenge.databaseBinding, expiresAt]), 'utf8');
}

/** A one-process launch barrier. No DB connection/import, Next, migration or
 * worker runs here before a valid permit. The launch callback is trusted and
 * receives precisely the configuration snapshot that was attested. Caller
 * must obtain the challenge/permit through a private, authenticated channel.
 * Not a replacement for a database login fence or independently verified
 * provider identity; it does not authorize opening a database role. */
export function createRecoveryLaunchGate<T>(input: {
    scope: RecoveryLaunchScope;
    runtimeEnv: NodeJS.ProcessEnv;
    operatorPublicKey: string;
    launch(env: Readonly<NodeJS.ProcessEnv>): T;
}) {
    const { installationId, operationId, revision, deploymentId, databaseId, authSecretFingerprint } = input.scope;
    if (![installationId, operationId, deploymentId, databaseId].every(validId) ||
        !Number.isSafeInteger(revision) || revision < 0 ||
        !input.runtimeEnv.DATABASE_URL || (authSecretFingerprint!==undefined&&(!/^[a-f0-9]{64}$/.test(authSecretFingerprint)||
        !/^[A-Za-z0-9_-]{43,128}$/.test(input.runtimeEnv.AUTH_SECRET??'')||recoveryAuthSecretFingerprint(input.runtimeEnv.AUTH_SECRET!)!==authSecretFingerprint))) throw new Error('Recovery launch configuration invalid');
    const key = createPublicKey(input.operatorPublicKey);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Recovery launch configuration invalid');
    // Capture all environment values once; later changes cannot alter which
    // endpoint or options the released child actually receives. Scheduled
    // workers remain paused for the separate final worker-opening step.
    const env: Readonly<NodeJS.ProcessEnv> = Object.freeze({ ...input.runtimeEnv, MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS: '1' });
    const nonce = randomBytes(32).toString('hex');
    const challenge: RecoveryLaunchChallenge = Object.freeze({
        installationId, operationId, revision, deploymentId, databaseId, nonce,
        databaseBinding: runtimeBindingForNonce(nonce, env.DATABASE_URL!),...(authSecretFingerprint?{authSecretFingerprint}:{}),
    });
    const startedAt = Date.now();
    let consumed = false;
    let stopped = false;
    return Object.freeze({
        challenge,
        stop() { stopped = true; },
        release(permit: RecoveryLaunchPermit): T | null {
            const now = Date.now();
            if (now < startedAt || now - startedAt > maxGateAgeMs) stopped = true;
            if (stopped || consumed ||
                !Number.isSafeInteger(permit?.expiresAt) || permit.expiresAt <= now ||
                permit.expiresAt - now > maxPermitAgeMs ||
                typeof permit.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(permit.signature)) return null;
            try {
                const signature = Buffer.from(permit.signature, 'base64');
                if (signature.toString('base64') !== permit.signature ||
                    !verify(null, recoveryLaunchPermitBytes(challenge, permit.expiresAt), key, signature)) return null;
            } catch { return null; }
            // An uncertain launch must never retry using this permit (even
            // when the callback throws or the child immediately exits).
            consumed = true;
            return input.launch(env);
        },
    });
}

/** Opt-in start composition only; npm start remains unchanged. The release
 * must come from the independent operator. This directly starts Next without
 * a shell, npm lifecycle hooks, or a migration command. Worker opening is a
 * subsequent explicit step. Next listens only on loopback; a separately
 * verified public readiness/maintenance supervisor is still required. */
export function createRecoveryNextLaunchGate(input: {
    scope: RecoveryLaunchScope;
    runtimeEnv: NodeJS.ProcessEnv;
    operatorPublicKey: string;
    appDirectory: string;
    localPort: number;
}) {
    if (!Number.isSafeInteger(input.localPort) || input.localPort < 1024 || input.localPort > 65535)
        throw new Error('Recovery launch configuration invalid');
    const appDirectory = resolve(input.appDirectory);
    const localPort = String(input.localPort);
    const requireAtApp = createRequire(resolve(appDirectory, 'package.json'));
    return createRecoveryLaunchGate<ChildProcess>({
        ...input,
        launch(env) {
            return spawn(process.execPath, [requireAtApp.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', localPort], {
                cwd: appDirectory,
                env: { ...env },
                stdio: 'inherit',
                shell: false,
            });
        },
    });
}
