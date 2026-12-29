// The encrypted file is streamed from the owner browser directly to 127.0.0.1.
import {createServer} from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
export function createLoopbackServer({coordinator,origin,port=17654,pairing=randomBytes(24).toString('base64url')}){
    const site=new URL(origin);
    if(site.protocol!=='https:'||site.origin!==origin||!Number.isInteger(port)||port<1024||port>65535)throw Error('invalid_loopback_config');
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, X-MRNode-Ticket, Content-Type','Access-Control-Allow-Private-Network':'true','Vary':'Origin','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
    const tokenMatches=value=>typeof value==='string'&&/^Bearer [A-Za-z0-9_-]+$/.test(value)&&value.length===7+pairing.length&&timingSafeEqual(Buffer.from(value),Buffer.from('Bearer '+pairing));
    let busy=false;
    const server=createServer({requestTimeout:660000,headersTimeout:15000},async(req,res)=>{
        const send=(status,body)=>{if(res.destroyed)return;res.writeHead(status,{...headers,'Content-Type':'application/json'});res.end(JSON.stringify(body));};
        if(req.headers.host!=='127.0.0.1:'+port||req.headers.origin!==origin){res.writeHead(403);res.end();return;}
        if(req.method==='OPTIONS'){res.writeHead(204,headers);res.end();return;}
        if(!tokenMatches(req.headers.authorization)){send(403,{status:'unavailable'});return;}
        if(req.method==='GET'&&req.url==='/catalog'){
            try{const catalog=await coordinator.catalog();send(200,{...catalog,busyOperation:busy||catalog.busyOperation});}catch{send(503,{status:'unavailable'});}return;
        }
        if(req.method!=='POST'||req.url!=='/execute'){send(404,{status:'unavailable'});return;}
        if(busy){send(409,{status:'busy'});return;}
        const encoded=req.headers['x-mrnode-ticket'];
        if(typeof encoded!=='string'||encoded.length>8192||!/^[A-Za-z0-9_-]+$/.test(encoded)){send(400,{status:'invalid'});return;}
        busy=true;
        try{
            const ticket=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
            const i=ticket?.ticket?.intent;
            const file=i?.kind==='restore'||i?.kind==='verify';
            if(file&&req.headers['content-type']!=='application/octet-stream'){send(400,{status:'invalid'});return;}
            if(file&&req.headers['content-length']!==String(i.fileBytes)){send(400,{status:'invalid'});return;}
            if(!file&&Number(req.headers['content-length']??0)>0){send(400,{status:'invalid'});return;}
            const result=await coordinator.execute(ticket,file?req:undefined);
            send(200,result);
        }catch(e){
            const code=typeof e?.code==='string'&&/^[a-z_]{1,80}$/.test(e.code)?e.code:'operation_unconfirmed';
            send(409,{status:'refused',code});
        }finally{busy=false;}
    });
    return {pairing,start:()=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);}),close:()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
