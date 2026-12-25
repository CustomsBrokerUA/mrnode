import { handleSimpleBackupDownload } from '@/lib/simple-database-backup/runtime';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
    return handleSimpleBackupDownload(request);
}
