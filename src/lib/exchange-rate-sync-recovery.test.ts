// @vitest-environment node
import { afterEach,expect,it,vi } from 'vitest';
const mocks=vi.hoisted(()=>({findMany:vi.fn(),upsert:vi.fn(),getAllExchangeRates:vi.fn()}));
vi.mock('@/lib/db',()=>({db:{exchangeRate:{findMany:mocks.findMany,upsert:mocks.upsert}}}));
vi.mock('@/lib/nbu-api',()=>({getAllExchangeRates:mocks.getAllExchangeRates,formatDateToYYYYMMDD:()=>''}));
import {syncMissingExchangeRates} from './exchange-rate-sync';
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
it('does not read/write or request NBU during automatic recovery synchronization',async()=>{
    vi.stubEnv('MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS','1');
    expect(await syncMissingExchangeRates()).toBe(0);
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.getAllExchangeRates).not.toHaveBeenCalled();
});
it('retains the normal daily check when the recovery flag is absent',async()=>{
    vi.stubEnv('MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS',undefined);
    mocks.findMany.mockResolvedValue([{rate:1}]);
    vi.useFakeTimers();
    try{
        const pending=syncMissingExchangeRates();
        await vi.runAllTimersAsync();
        expect(await pending).toBe(0);
        expect(mocks.findMany).toHaveBeenCalledTimes(31);
        expect(mocks.getAllExchangeRates).not.toHaveBeenCalled();
    }finally{vi.useRealTimers();}
});
