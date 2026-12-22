import {handleRuntimeDatabaseManagement} from '@/lib/admin-database-backup/runtime-database-management';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request:Request){return handleRuntimeDatabaseManagement(request);}
