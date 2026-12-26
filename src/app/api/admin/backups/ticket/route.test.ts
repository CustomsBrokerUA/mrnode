// @vitest-environment node
import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest';
import {generateKeyPairSync} from 'node:crypto';
import {verifyTicket} from '@/lib/database-management/tickets.mjs';
const mocks=vi.hoisted(()=>({owner:vi.fn(),claim:vi.fn(),password:vi.fn(),db:vi.fn(),config:vi.fn()}));
vi.mock('@/lib/simple-database-backup/runtime',()=>({currentSimpleBackupOwner:mocks.owner,claimOwnerBackupOperation:mocks.claim,checkSimpleBackupOwnerPassword:mocks.password}));
vi.mock('@/lib/simple-database-backup/config',()=>({staticBackupConfig:mocks.config}));
vi.mock('@/lib/db',()=>({db:{$queryRaw:mocks.db}}));
import {POST} from './route';
const key=generateKeyPairSync('ed25519'), origin='https://example.invalid';
const owner={id:'owner',email:'fake@example.invalid',sessionVersion:3},source={name:'source',oid:'123',role:'runtime'};
const intent={kind:'switch',activeDatabaseId:'current',activeRevision:3,catalogRevision:4,targetId:'copy',targetRevision:2,confirmation:'copy'};
const release=vi.fn(async()=>{});
function request(body:unknown={intent,password:'synthetic'},actualOrigin=origin){return new Request(origin+'/api/admin/backups/ticket',{method:'POST',headers:{origin:actualOrigin,'content-type':'application/json'},body:JSON.stringify(body)});}
describe('database action ticket HTTP boundary',()=>{
 beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv('MRNODE_LOCAL_DATABASE_MANAGER','1');
  mocks.config.mockReturnValue({origin,database:source.name,sourceRole:source.role,exportConfig:{signingKey:key.privateKey}});
  mocks.owner.mockResolvedValue(owner);mocks.claim.mockResolvedValue({admitted:true,release});mocks.password.mockResolvedValue(true);mocks.db.mockResolvedValue([source]);
 });
 afterEach(()=>vi.unstubAllEnvs());
 it('is disabled by default',async()=>{vi.stubEnv('MRNODE_LOCAL_DATABASE_MANAGER','0');expect((await POST(request())).status).toBe(404);expect(mocks.owner).not.toHaveBeenCalled();});
 it('rejects wrong origin and extra intent fields',async()=>{expect((await POST(request(undefined,'https://other.invalid'))).status).toBe(403);expect((await POST(request({intent:{...intent,url:'postgres://fake'},password:'synthetic'}))).status).toBe(400);expect(mocks.password).not.toHaveBeenCalled();});
 it('rejects bad password, revoked owner and incorrect live DB',async()=>{
  mocks.password.mockResolvedValueOnce(false);expect((await POST(request())).status).toBe(403);
  mocks.owner.mockResolvedValueOnce(owner).mockResolvedValueOnce({...owner,sessionVersion:4});expect((await POST(request())).status).toBe(403);
  mocks.db.mockResolvedValueOnce([{...source,role:'other'}]);expect((await POST(request())).status).toBe(503);
 });
 it('returns signed exact source and revision without password or privileges',async()=>{
  const r=await POST(request());expect(r.status).toBe(200);const body=await r.json();
  expect(verifyTicket(body,key.publicKey).intent).toEqual(intent);
  expect(JSON.stringify(body)).not.toContain('synthetic');expect(release).toHaveBeenCalledOnce();
 });
});
