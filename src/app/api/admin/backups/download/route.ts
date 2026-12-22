import {handleRuntimeBackupDownload} from '@/lib/admin-database-backup/runtime-download';

export const runtime='nodejs';
export const dynamic='force-dynamic';

export async function POST(request:Request){
    return handleRuntimeBackupDownload(request);
}
