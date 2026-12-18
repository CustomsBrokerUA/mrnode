import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stub = vi.hoisted(() => ({auth:vi.fn(),findUnique:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/auth',()=>({auth:stub.auth}));
vi.mock('@/lib/db',()=>({db:{user:{findUnique:stub.findUnique}}}));
vi.mock('@/lib/admin-company-access',()=>({ADMIN_EMAIL:'owner@example.invalid'}));
import { currentDatabaseBackupOwner } from './owner-access';

const id='owner-1', email='owner@example.invalid';
describe('read-only backup inventory gate',()=>{
    beforeEach(()=>{
        vi.resetAllMocks();
        vi.stubEnv('MRNODE_DATABASE_BACKUP_UI_ENABLED','1');
        vi.stubEnv('MRNODE_DATABASE_BACKUP_OWNER_ID',id);
        stub.auth.mockResolvedValue({user:{id,email}});
        stub.findUnique.mockResolvedValue({id,email,sessionVersion:2});
    });
    afterEach(()=>vi.unstubAllEnvs());
    it('requires an enabled deployment and selected exact identity',async()=>{
        expect(await currentDatabaseBackupOwner()).toEqual({id,email,sessionVersion:2});
        expect(stub.findUnique).toHaveBeenCalledTimes(1);
    });
    it('hits neither database nor authentication while disabled',async()=>{
        vi.stubEnv('MRNODE_DATABASE_BACKUP_UI_ENABLED','0');
        expect(await currentDatabaseBackupOwner()).toBeNull();
        expect(stub.auth).not.toHaveBeenCalled();
    });
    it('denies a different account even with the expected email',async()=>{
        stub.auth.mockResolvedValue({user:{id:'other',email}});
        expect(await currentDatabaseBackupOwner()).toBeNull();
        expect(stub.findUnique).not.toHaveBeenCalled();
    });
    it('rechecks the current account independently from the signed session',async()=>{
        stub.findUnique.mockResolvedValue({id,email:'renamed@example.invalid',sessionVersion:3});
        expect(await currentDatabaseBackupOwner()).toBeNull();
    });
});
