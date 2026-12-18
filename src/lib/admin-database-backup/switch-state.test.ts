import { describe, expect, it } from 'vitest';
import { advanceSwitch, type DeploymentObservation, type SwitchState } from './switch-state';

const start:SwitchState={phase:'freeze',originalId:'old',targetId:'new',activeId:'old',revision:1,expectedWorkerCount:1};
const go=(s:SwitchState,type:DeploymentObservation['type'],observedDatabaseId?:string,workerCount?:number)=>
    advanceSwitch(s,{revision:s.revision,type,observedDatabaseId,workerCount});
const freeze=go(start,'writes-frozen','old',0)!;
const deploying=go(freeze,'deployment-started')!;
const verified=go(deploying,'healthy','new',0)!;
describe('database switch state machine',()=>{
    it('opens writes to the verified target only after the old worker stopped',()=>{
        expect(freeze.activeId).toBe('old');
        expect(deploying.activeId).toBe('old');
        expect(verified.phase).toBe('open-target');
        expect(verified.activeId).toBe('new');
        expect(go(verified,'writes-enabled','new',1)?.phase).toBe('done');
    });
    it('rejects the wrong database, two workers, and healthy events out of order',()=>{
        expect(go(start,'writes-frozen','old',1)).toBeNull();
        expect(go(deploying,'healthy','old',0)).toBeNull();
        expect(go(verified,'writes-enabled','new',2)).toBeNull();
        expect(go(start,'healthy','new',0)).toBeNull();
    });
    it('requires revision consistency to replay provider events',()=>{
        expect(advanceSwitch(deploying,{revision:1,type:'healthy',observedDatabaseId:'new',workerCount:0})).toBeNull();
    });
    it('rolls back a failed verification to the original before writes may reopen',()=>{
        const rollback=go(deploying,'failure')!;
        expect(rollback.phase).toBe('rollback');
        const restarter=go(rollback,'deployment-started')!;
        expect(go(restarter,'healthy','new',0)).toBeNull();
        const old=go(restarter,'healthy','old',0)!;
        expect(go(old,'writes-enabled','old',1)?.phase).toBe('rolled-back');
    });
    it('stops for manual recovery if writes may have reached the new database',()=>{
        expect(go(verified,'failure')?.phase).toBe('needs-recovery');
        expect(go(go(deploying,'failure')!,'failure')?.phase).toBe('needs-recovery');
    });
});
