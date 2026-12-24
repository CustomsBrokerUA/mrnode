import 'server-only';
import {PrismaClient} from '@prisma/client';
import {parseInventoryConfig} from './inventory-access';
export type RestorePendingStatus='idle'|'reserved'|'provisioning'|'plan-issued'|'expired'|'unavailable';
const valid=new Set(['reserved','provisioning','plan-issued','expired']);
export async function readPendingRestoreState(read:()=>Promise<Array<{state:string}>>):Promise<RestorePendingStatus>{
    try{
        const rows=await read();
        if(rows.length===0)return 'idle';
        if(rows.length!==1||!valid.has(rows[0].state))return 'unavailable';
        return rows[0].state as RestorePendingStatus;
    }catch{return 'unavailable';}
}
let configKey:string|undefined,client:PrismaClient|undefined;
/** Owner page calls only after checking current owner. This role cannot update
 * anything and receives a projected state, no task ID or temporary secret. */
export async function readRuntimeRestoreStatus():Promise<RestorePendingStatus>{
    const config=parseInventoryConfig(process.env);
    if(!config)return 'unavailable';
    const key=JSON.stringify(config);
    if(client&&configKey!==key)return 'unavailable';
    client??=new PrismaClient({datasources:{db:{url:config.url}}});configKey=key;
    return readPendingRestoreState(()=>client!.$queryRaw<Array<{state:string}>>`
        SELECT state FROM mrnode_control.restore_pending_status WHERE installation_id=${config.installationId}::uuid
    `);
}
