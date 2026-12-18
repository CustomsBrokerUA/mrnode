import 'server-only';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { currentDatabaseBackupOwner } from './owner-access';
import { withBackupReauthentication } from './protected-command';
import type { BackupCommand } from './protected-command';
import type { CatalogOwner } from './catalog-policy';
import type { PostgresBackupAttemptWindow } from './reauth-window';

/** Internal adapter only; deliberately not a Next Server Action or a route. */
export function submitProtectedBackupCommand<T>(
    input: unknown,
    limiter: Pick<PostgresBackupAttemptWindow, 'claim'>,
    dispatch: (command: BackupCommand, owner: CatalogOwner) => Promise<T>,
) {
    return withBackupReauthentication(input, {
        currentOwner: currentDatabaseBackupOwner,
        claimAttempt: () => limiter.claim(),
        credentialFor: async owner => {
            const row = await db.user.findFirst({
                where: { id: owner.id, email: owner.email, sessionVersion: owner.sessionVersion },
                select: { passwordHash: true, sessionVersion: true },
            });
            return row?.passwordHash ? { passwordHash: row.passwordHash, sessionVersion: row.sessionVersion } : null;
        },
        comparePassword: (password, hash) => bcrypt.compare(password, hash),
    }, dispatch);
}
