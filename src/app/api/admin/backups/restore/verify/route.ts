import {handleRuntimeRestoreVerify} from '@/lib/admin-database-backup/runtime-restore-verify';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request:Request){return handleRuntimeRestoreVerify(request);}
