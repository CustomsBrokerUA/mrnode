import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { ADMIN_EMAIL } from '@/lib/admin-company-access';
import { isBackupOwner, type CatalogOwner } from './catalog-policy';

/** A database owner role or a global admin role alone never grants backup access. */
export async function currentDatabaseBackupOwner(): Promise<CatalogOwner | null> {
    const ownerId = process.env.MRNODE_DATABASE_BACKUP_OWNER_ID?.trim();
    if (process.env.MRNODE_DATABASE_BACKUP_UI_ENABLED !== '1' || !ownerId) return null;
    const user = (await auth())?.user;
    if (user?.id !== ownerId || user.email !== ADMIN_EMAIL) return null;
    const account = await db.user.findUnique({
        where: { id: ownerId },
        select: { id: true, email: true, sessionVersion: true },
    });
    return isBackupOwner({ enabled: true, ownerId, ownerEmail: ADMIN_EMAIL }, account) ? account : null;
}
