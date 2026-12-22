import {handleRuntimeRestoreStage} from '@/lib/admin-database-backup/runtime-upload';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request:Request){return handleRuntimeRestoreStage(request,'authorize');}
