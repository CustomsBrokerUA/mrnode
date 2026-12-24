import 'server-only';
import { z } from 'zod';
import type { CatalogOwner } from './catalog-policy';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const revision = z.number().int().min(0).max(2147483647);
const catalog = { catalogRevision: revision };
const commandSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('download'), activeDatabaseId: id, ...catalog }).strict(),
    z.object({ kind: z.literal('restore-separate'), receiptId: z.uuid(), ...catalog }).strict(),
    z.object({ kind: z.literal('verify-restored'), ...catalog }).strict(),
    z.object({ kind: z.literal('switch'), fromId: id, toId: id, toRevision: revision, confirmation: id, ...catalog }).strict(),
    z.object({
        kind: z.literal('make-active-permanent'), activeDatabaseId: id, activeRevision: revision,
        retiredDatabaseId: id, retiredRevision: revision, confirmation: id, ...catalog,
    }).strict(),
    z.object({ kind: z.literal('delete'), databaseId: id, databaseRevision: revision, confirmation: id, ...catalog }).strict(),
]);
const requestSchema = z.object({
    command: commandSchema,
    password: z.string().min(1).max(72).refine(password => Buffer.byteLength(password, 'utf8') <= 72),
}).strict();

export type BackupCommand = z.infer<typeof commandSchema>;
export type CredentialSnapshot = { sessionVersion: number; passwordHash: string };

type Preconditions = {
    currentOwner(): Promise<CatalogOwner | null>;
    claimAttempt(): Promise<boolean>;
    credentialFor(owner: CatalogOwner): Promise<CredentialSnapshot | null>;
    comparePassword(value: string, hash: string): Promise<boolean>;
};
export type ProtectedCommandResult<T> =
    { status: 'invalid-request' | 'unavailable' | 'confirmation-required' | 'throttled' | 'verification-failed' | 'access-changed' }
    | { status: 'submitted'; result: T };

/** Internal only. No token or reusable reauth flag leaves this function.
 * The final dispatcher must still verify current target/version and write fences.
 */
export async function withBackupReauthentication<T>(
    raw: unknown,
    gate: Preconditions,
    dispatch: (command: BackupCommand, owner: CatalogOwner) => Promise<T>,
): Promise<ProtectedCommandResult<T>> {
    const request = requestSchema.safeParse(raw);
    if (!request.success) return { status: 'invalid-request' };
    const { command, password } = request.data;
    if ((command.kind === 'switch' && (command.confirmation !== command.toId || command.fromId === command.toId)) ||
        (command.kind === 'make-active-permanent' && (command.retiredDatabaseId !== command.confirmation ||
            command.activeDatabaseId === command.retiredDatabaseId)) ||
        (command.kind === 'delete' && command.confirmation !== command.databaseId)) return { status: 'confirmation-required' };

    let owner: CatalogOwner;
    try {
        const first = await gate.currentOwner();
        if (!first) return { status: 'unavailable' };
        if (!await gate.claimAttempt()) return { status: 'throttled' };
        const credential = await gate.credentialFor(first);
        if (!credential || credential.sessionVersion !== first.sessionVersion) return { status: 'verification-failed' };
        if (!await gate.comparePassword(password, credential.passwordHash)) return { status: 'verification-failed' };
        const second = await gate.currentOwner();
        if (!second || first.id !== second.id || first.email !== second.email || first.sessionVersion !== second.sessionVersion) {
            return { status: 'access-changed' };
        }
        const currentCredential = await gate.credentialFor(second);
        if (!currentCredential || currentCredential.sessionVersion !== second.sessionVersion ||
            currentCredential.passwordHash !== credential.passwordHash) return { status: 'access-changed' };
        owner = second;
    } catch {
        // Never dispatch when either authentication store is unavailable.
        return { status: 'unavailable' };
    }
    // Do not retry dispatch automatically when its outcome is uncertain.
    const result = await dispatch(command, owner);
    return { status: 'submitted', result };
}
