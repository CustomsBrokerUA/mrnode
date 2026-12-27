'use client';
import { useEffect } from 'react';

// There is intentionally no timer. Only a visible dashboard mount or a genuine
// user input can initiate an occasional probe; idle tabs never keep Render awake.
export function ActiveMailActivity() {
    useEffect(()=>{
        let last=0, pending:AbortController|undefined;
        const check=()=>{
            if(document.visibilityState!=='visible'||!navigator.onLine||pending||Date.now()-last<5*60_000)return;
            last=Date.now();
            const controller=new AbortController();pending=controller;
            void fetch('/api/mail-activity',{method:'POST',credentials:'same-origin',cache:'no-store',signal:controller.signal})
                .then(response=>{if(response.ok&&!controller.signal.aborted)window.dispatchEvent(new Event('mrnode-mail-activity-complete'));})
                .catch(()=>{}).finally(()=>{if(pending===controller)pending=undefined;});
        };
        const input=(event:Event)=>{if(event.isTrusted)check();};
        const hide=()=>{if(document.visibilityState!=='visible')pending?.abort();};
        const pagehide=()=>pending?.abort();
        document.addEventListener('pointerdown',input,{passive:true});
        document.addEventListener('keydown',input);
        document.addEventListener('visibilitychange',hide);
        window.addEventListener('pagehide',pagehide);
        check();
        return ()=>{
            pending?.abort();
            document.removeEventListener('pointerdown',input);
            document.removeEventListener('keydown',input);
            document.removeEventListener('visibilitychange',hide);
            window.removeEventListener('pagehide',pagehide);
        };
    },[]);
    return null;
}
