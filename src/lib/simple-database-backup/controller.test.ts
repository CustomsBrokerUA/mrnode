import { describe, it, expect, vi } from 'vitest';
import { Readable } from 'node:stream';
import { createSimpleBackupController } from './controller';
const origin='https://example.invalid';
const owner={id:'fake-owner',email:'owner@example.invalid',sessionVersion:2};
function req(body:unknown={password:'fake'},extra:Record<string,string>={},method='POST') {
    return new Request(origin+'/api/admin/backups/download',{method,headers:{origin,'content-type':'application/json','sec-fetch-site':'same-origin',...extra},body:method==='POST'?JSON.stringify(body):undefined});
}
function setup() {
    const bytes=Buffer.alloc(100,7);
    const release=vi.fn(async()=>{}),dispose=vi.fn(async()=>{});
    const deps={enabled:true,origin,owner:vi.fn(async()=>owner as typeof owner|null),
        claim:vi.fn(async()=>({admitted:true as const,release})),
        checkPassword:vi.fn(async()=>true),generate:vi.fn(async()=>({contentLength:bytes.length,openDownload:()=>Readable.from([bytes]),dispose}))};
    return {deps,bytes,dispose,release,run:createSimpleBackupController(deps)};
}
describe('single-source owner-only backup',()=>{
    it('returns one complete attachment after current password and access',async()=>{
        const x=setup(),r=await x.run(req());
        expect(r.status).toBe(200);
        expect(r.headers.get('content-disposition')).toBe('attachment; filename="mrnode-backup.mrnode"');
        expect(r.headers.get('cache-control')).toBe('no-store');
        expect(Buffer.from(await r.arrayBuffer())).toEqual(x.bytes);
        expect(x.deps.owner).toHaveBeenCalledTimes(3);
        expect(x.deps.checkPassword).toHaveBeenCalledWith(owner,'fake');
        expect(x.release).toHaveBeenCalledTimes(1);
    });
    it('defaults off without checking auth',async()=>{const x=setup();x.deps.enabled=false;expect((await x.run(req())).status).toBe(404);expect(x.deps.owner).not.toHaveBeenCalled();});
    it('does not accept GET',async()=>{const x=setup();expect((await x.run(req({}, {},'GET'))).status).toBe(405);});
    it('rejects foreign origin and cross-site even if signed in',async()=>{const x=setup();expect((await x.run(req({}, {origin:'https://other.invalid'}))).status).toBe(403);expect((await x.run(req({}, {'sec-fetch-site':'cross-site'}))).status).toBe(403);expect(x.deps.owner).not.toHaveBeenCalled();});
    it('rejects missing origin',async()=>{const x=setup(); const r=new Request(origin,{method:'POST',headers:{'content-type':'application/json'},body:'{"password":"fake"}'});expect((await x.run(r)).status).toBe(403);});
    it('does not issue a dump for unauthenticated or non-owner',async()=>{const x=setup();x.deps.owner.mockResolvedValue(null);expect((await x.run(req())).status).toBe(403);expect(x.deps.claim).not.toHaveBeenCalled();});
    it.each([{password:'fake',databaseUrl:'postgres://foreign'}, {password:'x'.repeat(2000)}, {password:'😀'.repeat(19)}, {password:''}, {}])('rejects invalid input without opening a lease',async body=>{const x=setup();expect((await x.run(req(body))).status).toBe(400);expect(x.deps.claim).not.toHaveBeenCalled();});
    it('wrong password never generates an archive',async()=>{const x=setup();x.deps.checkPassword.mockResolvedValue(false);expect((await x.run(req())).status).toBe(403);expect(x.deps.generate).not.toHaveBeenCalled();expect(x.release).toHaveBeenCalledTimes(1);});
    it.each([409,429] as const)('rejects concurrent or rate-capped requests: %s',async status=>{
        const x=setup(),run=createSimpleBackupController({...x.deps,claim:async()=>({admitted:false,status})});
        expect((await run(req())).status).toBe(status);expect(x.deps.checkPassword).not.toHaveBeenCalled();
    });
    it('rejects revoked access before dump',async()=>{const x=setup();x.deps.owner.mockResolvedValueOnce(owner).mockResolvedValueOnce(null);expect((await x.run(req())).status).toBe(403);expect(x.deps.generate).not.toHaveBeenCalled();});
    it('disposes a completed archive if password/session changes during dump',async()=>{const x=setup();x.deps.owner.mockResolvedValueOnce(owner).mockResolvedValueOnce(owner).mockResolvedValueOnce({...owner,sessionVersion:3});expect((await x.run(req())).status).toBe(403);expect(x.dispose).toHaveBeenCalledTimes(1);});
    it('fails closed on export error and releases lock',async()=>{const x=setup();x.deps.generate.mockRejectedValue(new Error('failure'));expect((await x.run(req())).status).toBe(503);expect(x.release).toHaveBeenCalledTimes(1);});
    it('disposes impossible archive length',async()=>{const x=setup();x.deps.generate.mockResolvedValue({contentLength:71,openDownload:()=>Readable.from([]),dispose:x.dispose});expect((await x.run(req())).status).toBe(503);expect(x.dispose).toHaveBeenCalledTimes(1);});
});
