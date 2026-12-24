// @vitest-environment node
import {expect,it} from 'vitest';
import {randomBytes,createHash} from 'node:crypto';
import {encode,decode} from '@auth/core/jwt';
it('real Auth.js JWT rejects pre-emergency cookie with new session secret even at same account session version',async()=>{
    const old=randomBytes(32).toString('base64url'),fresh=randomBytes(32).toString('base64url'),salt='synthetic-auth-session';
    const fingerprint=(v:string)=>createHash('sha256').update(v).digest('hex');
    expect(fingerprint(old)).not.toBe(fingerprint(fresh));
    const token={sub:'fictional-user',sessionVersion:12};
    const prior=await encode({secret:old,salt,token,maxAge:60});
    expect(await decode({secret:old,salt,token:prior})).toMatchObject(token);
    await expect(decode({secret:fresh,salt,token:prior})).rejects.toThrow();
    const current=await encode({secret:fresh,salt,token,maxAge:60});
    expect(await decode({secret:fresh,salt,token:current})).toMatchObject(token);
});
