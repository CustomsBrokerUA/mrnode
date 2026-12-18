import { notFound } from 'next/navigation';
import { currentDatabaseBackupOwner } from '@/lib/admin-database-backup/owner-access';
import { readDatabaseBackupInventory } from '@/lib/admin-database-backup/inventory-access';
import { DatabaseBackupScreen } from './screen';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function DatabaseBackupPage() {
    if (!await currentDatabaseBackupOwner()) notFound();
    const result = await readDatabaseBackupInventory();
    return <DatabaseBackupScreen inventory={result.status === 'ready' ? result.inventory : null} />;
}
