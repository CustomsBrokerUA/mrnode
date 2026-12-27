import { currentSimpleBackupOwner } from '@/lib/simple-database-backup/runtime';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(){
    const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
    try{
        if(!await currentSimpleBackupOwner())return new Response(null,{status:403,headers});
        return Response.json({ready:true},{headers});
    }catch{return new Response(null,{status:503,headers});}
}
