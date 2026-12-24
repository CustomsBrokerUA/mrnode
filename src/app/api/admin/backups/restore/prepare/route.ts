import {handleRuntimeRestorePrepare} from '@/lib/admin-database-backup/runtime-restore-prepare';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request:Request){return handleRuntimeRestorePrepare(request);}
