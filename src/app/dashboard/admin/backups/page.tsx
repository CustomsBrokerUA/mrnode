import { notFound } from 'next/navigation';
import { currentDatabaseBackupOwner } from '@/lib/admin-database-backup/owner-access';
import { readDatabaseBackupInventory } from '@/lib/admin-database-backup/inventory-access';
import { DatabaseBackupScreen } from './screen';
import {runtimeUploadIntent} from '@/lib/admin-database-backup/runtime-upload-intent';
import {runtimeDownloadIntent} from '@/lib/admin-database-backup/runtime-download-intent';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function DatabaseBackupPage() {
    if (!await currentDatabaseBackupOwner()) notFound();
    const result = await readDatabaseBackupInventory();
    const inventory=result.status==='ready'?result.inventory:null;
    return <DatabaseBackupScreen inventory={inventory} downloadIntent={runtimeDownloadIntent(inventory)} uploadIntent={runtimeUploadIntent(inventory)} />;
}
