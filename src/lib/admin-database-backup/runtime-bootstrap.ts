import 'server-only';
import {createHash,createPrivateKey,randomBytes,sign,verify,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import type {PrismaClient,Prisma} from '@prisma/client';
import {runtimeBindingForNonce,recoveryAuthSecretFingerprint} from './runtime-launch-gate';
import {lockBackupRegistryView} from './control-registry';
import {hasOrdinaryRollbackApproval} from './rollback-approval';
const uuid=z.string().uuid(),id=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),hex=z.string().regex(/^[a-f0-9]{64}$/),deploy=z.string().regex(/^dep-[a-z0-9]+$/);
const requestSchema=z.object({installationId:uuid,operationId:uuid.nullable(),serviceId:z.string().regex(/^srv-[a-z0-9]+$/),
    instanceId:id,artifact:z.string().regex(/^[a-f0-9]{40}$|^sha256:[a-f0-9]{64}$/),token:hex,nonce:hex,databaseBinding:hex,authSecretFingerprint:hex.optional()}).strict();
export type BootstrapRequest=z.infer<typeof requestSchema>;
type Pending={claim_id:string;operation_id:string;target_id:string;service_id:string;expected_artifact:string;prior_instances:string[];
    created_at:Date;expires_at:Date;deployment_id:string|null;instance_id:string|null;verifyRevision:number;authSecretFingerprint?:string};
const digest=(token:string)=>createHash('sha256').update(token,'utf8').digest('hex');
/** Live Free QA (22 Dec): Render's API returns service ID + pod suffix,
 * while RENDER_INSTANCE_ID includes the hibernate deployment hash; observed 7- and 8-hex values show its formatted length varies. Accept a bounded nonempty lowercase hex field, never use it as identity. This is
 * only a narrowly observed alias, not a general suffix/hostname rule. */
export function renderFreeHibernateProviderId(serviceId:string,runtimeId:string):string|null {
    if(!/^srv-[a-z0-9]+$/.test(serviceId)||serviceId!==serviceId.trim())return null;
    const prefix=serviceId+'-hibernate-';
    if(!runtimeId.startsWith(prefix))return null;
    const tail=runtimeId.slice(prefix.length),match=/^[a-f0-9]{1,10}-([a-z0-9]{5})$/.exec(tail);
    return match?.[0]===tail?serviceId+'-'+match[1]:null;
}
function priorInstanceId(request:BootstrapRequest){
    // Conservatively exclude both representations even if alias support is OFF.
    return renderFreeHibernateProviderId(request.serviceId,request.instanceId)??request.instanceId;
}
function excludesPrior(request:BootstrapRequest,prior:readonly string[]){
    return !prior.includes(request.instanceId)&&!prior.includes(priorInstanceId(request));
}

export class PostgresRuntimeBootstrap{
    private readonly installationId:string;
    constructor(private readonly control:Pick<PrismaClient,'$transaction'>,installationId:string){this.installationId=uuid.parse(installationId);}
    private async expectedEmergencyFingerprint(tx:Prisma.TransactionClient,operationId:string){
        const [e]=await tx.$queryRaw<Array<{fingerprint:string}>>`SELECT manifest->>'newAuthSecretFingerprint' AS fingerprint FROM mrnode_control.emergency_release
            WHERE installation_id=${this.installationId}::uuid AND release_id=${operationId}::uuid AND started_at IS NOT NULL AND completed_at IS NULL`;
        return e&&hex.safeParse(e.fingerprint).success?e.fingerprint:null;
    }
    /** Only exact durable activation/rollback claim, before provider deploy. */
    async reserve(input:{claimId:string;operationId:string;targetId:string;token:string;serviceId:string;artifact:string;priorInstances:string[]}){
        const {claimId,operationId,targetId,token,serviceId,artifact,priorInstances}=input;
        if(!uuid.safeParse(claimId).success||!uuid.safeParse(operationId).success||!id.safeParse(targetId).success||!hex.safeParse(token).success||
            !/^srv-[a-z0-9]+$/.test(serviceId)||!requestSchema.shape.artifact.safeParse(artifact).success||priorInstances.length>20||
            new Set(priorInstances).size!==priorInstances.length||priorInstances.some(x=>!id.safeParse(x).success))return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row?.operation||row.operation.id!==operationId)return false;
            const state=row.operation.state;
            if(!['activate-target','rollback'].includes(state.phase)||targetId!==(state.phase==='rollback'?state.originalId:state.targetId))return false;
            if(state.phase==='rollback'&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return false;
            const n=await tx.$executeRaw`INSERT INTO mrnode_control.runtime_bootstrap(claim_id,installation_id,operation_id,target_id,token_digest,service_id,expected_artifact,prior_instances,expires_at)
                SELECT claim_id,${this.installationId}::uuid,${operationId}::uuid,${targetId},${digest(token)},${serviceId},${artifact},${JSON.stringify(priorInstances)}::jsonb,clock_timestamp()+interval '15 minutes'
                FROM mrnode_control.switch_step_claim WHERE claim_id=${claimId}::uuid AND installation_id=${this.installationId}::uuid AND operation_id=${operationId}::uuid
                AND revision=${state.revision} AND completed_at IS NULL ON CONFLICT DO NOTHING`;
            return n===1;
        });}catch{return false;}
    }
    /** Provider deploy ID is recorded once, before completing activation claim. */
    async bindDeployment(claimId:string,operationId:string,deploymentId:string){
        if(!uuid.safeParse(claimId).success||!uuid.safeParse(operationId).success||!deploy.safeParse(deploymentId).success)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row?.operation||row.operation.id!==operationId||!['activate-target','rollback'].includes(row.operation.state.phase))return false;
            if(row.operation.state.phase==='rollback'&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return false;
            return await tx.$executeRaw`UPDATE mrnode_control.runtime_bootstrap SET deployment_id=${deploymentId}
                WHERE claim_id=${claimId}::uuid AND installation_id=${this.installationId}::uuid AND operation_id=${operationId}::uuid
                AND deployment_id IS NULL AND expires_at>clock_timestamp()`===1;
        });}catch{return false;}
    }
    async pending(request:BootstrapRequest):Promise<Pending|null>{
        const r=requestSchema.safeParse(request);
        if(!r.success||request.installationId!==this.installationId)return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row?.operation||(request.operationId!==null&&row.operation.id!==request.operationId)||!['verify-target','verify-original'].includes(row.operation.state.phase))return null;
            if(row.operation.state.phase==='verify-original'&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return null;
            const authSecretFingerprint=row.operation.state.emergencyReleaseId?await this.expectedEmergencyFingerprint(tx,row.operation.id):undefined;
            if(row.operation.state.emergencyReleaseId&&(!authSecretFingerprint||r.data.authSecretFingerprint!==authSecretFingerprint))return null;
            const [p]=await tx.$queryRaw<Omit<Pending,'verifyRevision'>[]>`SELECT claim_id::text,operation_id::text,target_id,service_id,expected_artifact,prior_instances,created_at,expires_at,deployment_id,instance_id
                FROM mrnode_control.runtime_bootstrap WHERE installation_id=${this.installationId}::uuid AND operation_id=${row.operation.id}::uuid
                  AND token_digest=${digest(request.token)} AND service_id=${request.serviceId} AND expected_artifact=${request.artifact}
                  AND expires_at>clock_timestamp() AND deployment_id IS NOT NULL AND bound_at IS NULL`;
            if(!p||!Array.isArray(p.prior_instances)||!excludesPrior(request,p.prior_instances))return null;
            const [claim]=await tx.$queryRaw<Array<{deployment_id:string|null}>>`SELECT deployment_id FROM mrnode_control.switch_step_claim WHERE claim_id=${p.claim_id}::uuid
                AND completed_at IS NOT NULL AND revision=${row.revision-1}`;
            return claim?.deployment_id===p.deployment_id?{...p,verifyRevision:row.revision,...(authSecretFingerprint?{authSecretFingerprint}:{})}:null;
        });}catch{return null;}
    }
    /** Authenticate the waiting process again for exact OPEN phase without a
     * reusable app session. Bootstrap token is known only to the newly
     * provisioned instance; old instance/nonce/artifact cannot match. */
    async readBound(request:BootstrapRequest){
        if(!requestSchema.safeParse(request).success||request.installationId!==this.installationId)return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row?.operation||!['open-target','open-original'].includes(row.operation.state.phase)||
                (request.operationId!==null&&request.operationId!==row.operation.id))return null;
            if(row.operation.state.phase==='open-original'&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return null;
            const authSecretFingerprint=row.operation.state.emergencyReleaseId?await this.expectedEmergencyFingerprint(tx,row.operation.id):undefined;
            if(row.operation.state.emergencyReleaseId&&(!authSecretFingerprint||request.authSecretFingerprint!==authSecretFingerprint))return null;
            const [p]=await tx.$queryRaw<Array<{deployment_id:string;target_id:string;instance_id:string;operation_id:string}>>`
                SELECT b.deployment_id,b.target_id,b.instance_id,b.operation_id::text
                FROM mrnode_control.runtime_bootstrap b JOIN mrnode_control.switch_step_claim s ON s.claim_id=b.claim_id
                WHERE b.installation_id=${this.installationId}::uuid AND b.operation_id=${row.operation.id}::uuid
                  AND b.token_digest=${digest(request.token)} AND b.service_id=${request.serviceId} AND b.expected_artifact=${request.artifact}
                  AND b.instance_id=${request.instanceId} AND b.nonce=${request.nonce} AND b.bound_at IS NOT NULL
                  AND b.expires_at>clock_timestamp() AND s.completed_at IS NOT NULL AND s.revision=${row.revision-2}
            `;
            return p&&p.target_id===row.operation.state.activeId?{deploymentId:p.deployment_id,databaseId:p.target_id,phase:row.operation.state.phase as 'open-target'|'open-original',
                instanceId:p.instance_id,operationId:p.operation_id,revision:row.revision,...(authSecretFingerprint?{authSecretFingerprint}:{})}:null;
        });}catch{return null;}
    }

    /** Consume only after independently verified fresh live provider instance. */
    async consume(request:BootstrapRequest,p:Pending){
        if(!requestSchema.safeParse(request).success||request.installationId!==this.installationId||!p.deployment_id||(request.operationId!==null&&p.operation_id!==request.operationId))return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row?.operation||row.operation.id!==p.operation_id||row.revision!==p.verifyRevision||!['verify-target','verify-original'].includes(row.operation.state.phase))return false;
            if(row.operation.state.phase==='verify-original'&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return false;
            if(row.operation.state.emergencyReleaseId){
                const expected=await this.expectedEmergencyFingerprint(tx,row.operation.id);
                if(!expected||p.authSecretFingerprint!==expected||request.authSecretFingerprint!==expected)return false;
            }
            return await tx.$executeRaw`UPDATE mrnode_control.runtime_bootstrap SET instance_id=${request.instanceId},nonce=${request.nonce},bound_at=clock_timestamp()
                WHERE claim_id=${p.claim_id}::uuid AND installation_id=${this.installationId}::uuid AND operation_id=${row.operation.id}::uuid
                  AND token_digest=${digest(request.token)} AND service_id=${request.serviceId} AND expected_artifact=${request.artifact}
                  AND deployment_id=${p.deployment_id} AND NOT prior_instances ? ${request.instanceId}
                  AND NOT prior_instances ? ${priorInstanceId(request)} AND bound_at IS NULL AND expires_at>clock_timestamp()`===1;
        });}catch{return false;}
    }
}
type ProviderObservation={deploymentId:string;serviceId:string;artifact:string;live:boolean;noCompetingDeployment:boolean;
    instances:readonly {id:string;createdAtMs:number;ready:boolean}[];oldWritesClosed:boolean;targetWritesClosed:boolean;workerCount:number;
    /** Set only by the independent provider adapter after exact Free plan verification. */
    instanceIdentityMode?:'render-free-hibernate'};
type BootstrapResult={installationId:string;operationId:string;deploymentId:string;databaseId:string;instanceId:string;nonce:string;databaseBinding:string;launchRevision:number;expiresAt:number;authSecretFingerprint?:string};
export function runtimeBootstrapPermitBytes(p:BootstrapResult){return Buffer.from(JSON.stringify([p.authSecretFingerprint?'MRNODE_EMERGENCY_RENDER_BOOTSTRAP_V1':'MRNODE_RENDER_BOOTSTRAP_V1',p.installationId,p.operationId,p.deploymentId,p.databaseId,p.instanceId,p.nonce,p.databaseBinding,p.launchRevision,...(p.authSecretFingerprint?[p.authSecretFingerprint]:[]),p.expiresAt]));}
/** No undocumented RENDER_DEPLOY_ID and no public health-response inference.
 * Real adapter must independently verify provider service/deploy/artifact,
 * all old instances gone, exact new singleton and both writes closed. */
export async function issueRuntimeBootstrap(input:{registry:Pick<PostgresRuntimeBootstrap,'pending'|'consume'>;request:BootstrapRequest;
    operatorPrivateKey:string;expectedDatabaseBinding(targetId:string,nonce:string):Promise<string|null>;
    observe(pending:Pending):Promise<ProviderObservation|null>}):Promise<(BootstrapResult&{signature:string})|null>{
    try{
        const r=requestSchema.parse(input.request),p=await input.registry.pending(r);
        if(!p||!p.deployment_id||(p.authSecretFingerprint!==undefined&&p.authSecretFingerprint!==r.authSecretFingerprint)||await input.expectedDatabaseBinding(p.target_id,r.nonce)!==r.databaseBinding)return null;
        const key=createPrivateKey(input.operatorPrivateKey);
        if(key.asymmetricKeyType!=='ed25519')return null;
        const valid=(o:ProviderObservation|null)=>o?.deploymentId===p.deployment_id&&o.serviceId===r.serviceId&&o.artifact===r.artifact&&
            o.live===true&&o.noCompetingDeployment===true&&o.oldWritesClosed===true&&o.targetWritesClosed===true&&o.workerCount===0&&
            o.instances.length===1&&o.instances[0].ready===true&&
            (o.instances[0].id===r.instanceId||
                (o.instanceIdentityMode==='render-free-hibernate'&&o.instances[0].id===renderFreeHibernateProviderId(r.serviceId,r.instanceId)))&&
            o.instances[0].createdAtMs>=p.created_at.getTime()&&excludesPrior(r,p.prior_instances)&&!p.prior_instances.includes(o.instances[0].id);
        if(!valid(await input.observe(p))||!await input.registry.consume(r,p)||!valid(await input.observe(p)))return null;
        const result:BootstrapResult={installationId:r.installationId,operationId:p.operation_id,deploymentId:p.deployment_id,databaseId:p.target_id,
            instanceId:r.instanceId,nonce:r.nonce,databaseBinding:r.databaseBinding,launchRevision:p.verifyRevision+1,expiresAt:Date.now()+15000,...(p.authSecretFingerprint?{authSecretFingerprint:p.authSecretFingerprint}:{})};
        return {...result,signature:sign(null,runtimeBootstrapPermitBytes(result),key).toString('base64')};
    }catch{return null;}
}
export function verifyRuntimeBootstrap(input:{result:BootstrapResult&{signature:string};request:BootstrapRequest;operatorPublicKey:KeyObject}){
    try{
        const {result:r,request:q}=input;return r.installationId===q.installationId&&uuid.safeParse(r.operationId).success&&(q.operationId===null||r.operationId===q.operationId)&&r.instanceId===q.instanceId&&r.nonce===q.nonce&&
            r.databaseBinding===q.databaseBinding&&(r.authSecretFingerprint===undefined||(hex.safeParse(r.authSecretFingerprint).success&&r.authSecretFingerprint===q.authSecretFingerprint))&&Number.isSafeInteger(r.launchRevision)&&r.launchRevision>0&&deploy.safeParse(r.deploymentId).success&&id.safeParse(r.databaseId).success&&
            r.expiresAt>Date.now()&&r.expiresAt-Date.now()<=15000&&input.operatorPublicKey.type==='public'&&input.operatorPublicKey.asymmetricKeyType==='ed25519'&&
            typeof r.signature==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(r.signature)&&Buffer.from(r.signature,'base64').toString('base64')===r.signature&&
            verify(null,runtimeBootstrapPermitBytes(r),input.operatorPublicKey,Buffer.from(r.signature,'base64'));
    }catch{return false;}
}


/** Waiting runtime derives the exact binding from its own immutable config,
 * with documented Render instance/service/commit vars only. Do not import DB
 * or launch web/worker before signed bootstrap and launch permits. */
export function createRenderBootstrapRequest(env:NodeJS.ProcessEnv,installationId:string,operationId:string|null=null):BootstrapRequest|null{
    try{
        if(env.RENDER!=='true'||!env.DATABASE_URL)return null;
        const nonce=randomBytes(32).toString('hex');
        return requestSchema.parse({installationId,operationId,serviceId:env.RENDER_SERVICE_ID,instanceId:env.RENDER_INSTANCE_ID,
            artifact:env.RENDER_GIT_COMMIT||env.MRNODE_RECOVERY_IMAGE_DIGEST,token:env.MRNODE_RECOVERY_BOOTSTRAP_TOKEN,nonce,databaseBinding:runtimeBindingForNonce(nonce,env.DATABASE_URL),...(env.AUTH_SECRET&&/^[A-Za-z0-9_-]{43,128}$/.test(env.AUTH_SECRET)?{authSecretFingerprint:recoveryAuthSecretFingerprint(env.AUTH_SECRET)}:{})});
    }catch{return null;}
}
