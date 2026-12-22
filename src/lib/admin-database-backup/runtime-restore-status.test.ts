// @vitest-environment node
import {expect,it} from 'vitest';
import {readPendingRestoreState} from './runtime-restore-status';
it('only exposes exact safe pending phases; multiple or unknown rows fail closed',async()=>{
    for(const state of ['reserved','provisioning','plan-issued','expired'])expect(await readPendingRestoreState(async()=>[{state}])).toBe(state);
    expect(await readPendingRestoreState(async()=>[])).toBe('idle');
    expect(await readPendingRestoreState(async()=>[{state:'invalid'}])).toBe('unavailable');
    expect(await readPendingRestoreState(async()=>[{state:'reserved'},{state:'reserved'}])).toBe('unavailable');
    expect(await readPendingRestoreState(async()=>{throw new Error('connection');})).toBe('unavailable');
});
