import 'server-only';
import type {Prisma} from '@prisma/client';
import type {RegistryView} from './control-registry';
export function isRollbackPhase(phase:string){
    return ['rollback','verify-original','open-original'].includes(phase);
}
/** Both the operator claim path and the waiting runtime verify the same
 * exact, unexpired independent approval. No inference from an operation name. */
export async function hasOrdinaryRollbackApproval(tx:Prisma.TransactionClient,installationId:string,row:RegistryView):Promise<boolean>{
    const op=row.operation,state=op?.state;
    if(!op||!state||state.emergencyReleaseId||!isRollbackPhase(state.phase)||state.activeId!==state.originalId)return false;
    const offset=state.phase==='rollback'?0:state.phase==='verify-original'?1:2;
    const [approval]=await tx.$queryRaw<Array<{allowed:boolean}>>`
        SELECT EXISTS(SELECT 1 FROM mrnode_control.ordinary_rollback_approval a
            WHERE installation_id=${installationId}::uuid AND operation_id=${op.id}::uuid
            AND rollback_revision=${row.revision-offset} AND catalog_revision=${row.catalog.revision}
            AND original_id=${state.originalId} AND target_id=${state.targetId}
            AND approved_at<=clock_timestamp() AND expires_at>clock_timestamp()) AS allowed`;
    return approval?.allowed===true;
}
