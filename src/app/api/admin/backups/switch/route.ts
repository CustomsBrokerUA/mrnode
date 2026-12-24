import {handleRuntimeSwitchAdmission} from '@/lib/admin-database-backup/runtime-switch-admission';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request:Request){return handleRuntimeSwitchAdmission(request);}
