import {afterEach,describe,expect,it,vi} from 'vitest';
vi.mock('@/lib/simple-database-backup/runtime',()=>({currentSimpleBackupOwner:vi.fn()}));
import {currentSimpleBackupOwner} from '@/lib/simple-database-backup/runtime';
import {GET} from './route';

describe('owner-only backup readiness',()=>{
    afterEach(()=>vi.resetAllMocks());
    it('returns only a no-store readiness marker after checking the current owner',async()=>{
        vi.mocked(currentSimpleBackupOwner).mockResolvedValue({id:'fake',email:'fixture@example.invalid',sessionVersion:1});
        const response=await GET();
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('content-type')).toContain('application/json');
        expect(await response.json()).toEqual({ready:true});
        expect(currentSimpleBackupOwner).toHaveBeenCalledTimes(1);
    });
    it('fails closed without access or during database unavailability',async()=>{
        vi.mocked(currentSimpleBackupOwner).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('fixture'));
        const denied=await GET(),unavailable=await GET();
        expect(denied.status).toBe(403);expect(unavailable.status).toBe(503);
        expect(await denied.text()).toBe('');expect(await unavailable.text()).toBe('');
        expect(denied.headers.get('cache-control')).toBe('no-store');
        expect(unavailable.headers.get('cache-control')).toBe('no-store');
    });
});
