import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,render,waitFor} from '@testing-library/react';
import {WakeScreenRegistration} from '../wake-screen-registration';

const origin=location.origin;
function registration(scope:string,script:string,waiting?:string){
    return {scope:origin+scope,active:{scriptURL:origin+script},waiting:waiting?{scriptURL:origin+waiting}:null,
        installing:null,unregister:vi.fn(async()=>true)};
}
function setup(registrations:any[]){
    const sw={getRegistrations:vi.fn(async()=>registrations),register:vi.fn(async()=>({}))};
    Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:sw});
    return sw;
}
let contextDescriptor:PropertyDescriptor|undefined,workerDescriptor:PropertyDescriptor|undefined;
beforeEach(()=>{
    contextDescriptor=Object.getOwnPropertyDescriptor(window,'isSecureContext');
    workerDescriptor=Object.getOwnPropertyDescriptor(navigator,'serviceWorker');
    Object.defineProperty(window,'isSecureContext',{configurable:true,value:true});
});
afterEach(()=>{
    cleanup();
    if(workerDescriptor)Object.defineProperty(navigator,'serviceWorker',workerDescriptor);else Reflect.deleteProperty(navigator,'serviceWorker');
    if(contextDescriptor)Object.defineProperty(window,'isSecureContext',contextDescriptor);else Reflect.deleteProperty(window,'isSecureContext');
});
describe('wake registration limited to dashboard',()=>{
    it('flag off unregisters every exact own registration but not mixed/unrelated workers',async()=>{
        const root=registration('/','/mrnode-wake-sw.js'),narrow=registration('/dashboard','/mrnode-wake-sw.js');
        const other=registration('/dashboard/','/unrelated.js'),mixed=registration('/dashboard/archive','/unrelated.js','/mrnode-wake-sw.js');
        const sw=setup([root,narrow,other,mixed]);render(<WakeScreenRegistration enabled={false}/>);
        await waitFor(()=>expect(root.unregister).toHaveBeenCalledTimes(1));
        expect(narrow.unregister).toHaveBeenCalledTimes(1);expect(other.unregister).not.toHaveBeenCalled();
        expect(mixed.unregister).not.toHaveBeenCalled();expect(sw.register).not.toHaveBeenCalled();
    });
    it('enabled respects root, exact dashboard and nested unrelated overlaps',async()=>{
        for(const scope of ['/','/dashboard','/dashboard/','/dashboard/archive/']){
            const other=registration(scope,'/unrelated.js'),sw=setup([other]);
            render(<WakeScreenRegistration enabled/>);await act(async()=>{});
            expect(sw.getRegistrations).toHaveBeenCalledTimes(1);
            expect(sw.register).not.toHaveBeenCalled();expect(other.unregister).not.toHaveBeenCalled();cleanup();
        }
    });
    it('does not interfere with unrelated login scope and chooses narrow dashboard scope',async()=>{
        const other=registration('/login','/unrelated.js'),sw=setup([other]);render(<WakeScreenRegistration enabled/>);
        await waitFor(()=>expect(sw.register).toHaveBeenCalledWith('/mrnode-wake-sw.js',{scope:'/dashboard',updateViaCache:'none'}));
        expect(other.unregister).not.toHaveBeenCalled();
    });
    it('migrates only obsolete own root registration to narrow scope',async()=>{
        const root=registration('/','/mrnode-wake-sw.js'),other=registration('/login','/unrelated.js'),sw=setup([root,other]);
        render(<WakeScreenRegistration enabled/>);
        await waitFor(()=>expect(sw.register).toHaveBeenCalledWith('/mrnode-wake-sw.js',{scope:'/dashboard',updateViaCache:'none'}));
        expect(root.unregister).toHaveBeenCalledTimes(1);expect(other.unregister).not.toHaveBeenCalled();
    });
});
