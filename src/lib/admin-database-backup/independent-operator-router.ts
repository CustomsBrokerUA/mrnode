import 'server-only';
import {createServer,type ServerOptions} from 'node:https';
import {Readable} from 'node:stream';
type Handler=(request:Request)=>Promise<Response>;
const deny=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
/** No catch-all proxy, no application auth, no provider secrets in responses.
 * All handlers are independently configured server-only. Disable unconfigured
 * capability by omission; never infer destination from input browser URL. */
export function createIndependentOperatorRouter(input:{
    origin:string;proof?:Handler;stage?:Handler;plan?:Handler;verify?:Handler;switchAdmission?:Handler;management?:Handler;offline?:Handler;bootstrap?:Handler;open?:Handler;
}){
    const origin=new URL(input.origin);
    if(origin.protocol!=='https:'||origin.origin!==input.origin||origin.username||origin.password)throw new Error('Invalid operator origin');
    const handlers=new Map<string,Handler|undefined>([
        ['/internal/mrnode/backup-proof',input.proof],['/internal/mrnode/restore-stage',input.stage],['/internal/mrnode/restore-discard',input.stage],
        ['/internal/mrnode/restore-plan',input.plan],['/internal/mrnode/restore-verify',input.verify],['/internal/mrnode/switch-admit',input.switchAdmission],
        ['/internal/mrnode/database-management',input.management],['/internal/mrnode/runtime-bootstrap',input.bootstrap],['/internal/mrnode/runtime-open-ready',input.open],['/internal/mrnode/runtime-launch',input.open],['/internal/mrnode/runtime-traffic',input.open],['/internal/mrnode/runtime-confirm',input.open],['/internal/mrnode/offline-owner/challenge',input.offline],
        ['/internal/mrnode/offline-owner/authorize',input.offline],['/internal/mrnode/offline-owner/stage',input.offline],
    ]);
    return async(request:Request)=>{
        try{
            const url=new URL(request.url);
            if(url.origin!==origin.origin||url.search||url.username||url.password||request.method!=='POST'||
                request.headers.has('host')&&request.headers.get('host')!==origin.host)return deny(404);
            const handler=handlers.get(url.pathname);
            return handler?await handler(request):deny(404);
        }catch{return deny(503);}
    };
}
/** Real standalone TLS boundary (local QA by default). Deliberately no
 * forwarding-header trust and no public production binding in this helper.
 * Dedicated HTTPS origin/cert and operator-only process; health is liveness. */
export function createIndependentOperatorTlsServer(input:{
    origin:string;tls:Pick<ServerOptions,'key'|'cert'>;handle:Handler;
}){
    const expected=new URL(input.origin);
    if(expected.protocol!=='https:'||expected.origin!==input.origin||!input.tls.key||!input.tls.cert)throw new Error('Invalid TLS operator config');
    return createServer({key:input.tls.key,cert:input.tls.cert,minVersion:'TLSv1.2'},async(req,res)=>{
        const cancel=new AbortController();
        req.on('aborted',()=>cancel.abort());res.on('close',()=>{if(!res.writableFinished)cancel.abort();});
        try{
            if(req.headers.host!==expected.host||!req.url?.startsWith('/')||req.url.startsWith('//')||req.url.includes('\\')||req.headers.upgrade){res.writeHead(400);res.end();return;}
            if(req.method==='GET'&&req.url==='/__mrnode_operator_health'){
                res.writeHead(200,{'Cache-Control':'no-store','Content-Type':'text/plain'});res.end('operator alive');return;
            }
            if(req.method!=='POST'){res.writeHead(404);res.end();return;}
            const headers=new Headers();
            for(const [key,value] of Object.entries(req.headers))if(typeof value==='string'&&!key.startsWith('x-forwarded-')&&key!=='forwarded')headers.set(key,value);
            const request=new Request(input.origin+req.url,{method:'POST',headers,body:Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>,
                duplex:'half',signal:cancel.signal} as RequestInit&{duplex:'half'});
            const response=await input.handle(request);
            res.writeHead(response.status,Object.fromEntries(response.headers));
            if(!response.body){res.end();return;}
            const stream=Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>);
            stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
        }catch{if(!res.headersSent)res.writeHead(503,{'Cache-Control':'no-store'});res.end();}
    });
}
