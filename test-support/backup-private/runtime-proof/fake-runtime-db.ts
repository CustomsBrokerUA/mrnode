let observed:unknown=null;
let failure=false;
let beforeReturn:()=>void=()=>{};
export let queries:string[]=[];
export function fixture(value:unknown,fail=false,before:()=>void=()=>{}){observed=value;failure=fail;beforeReturn=before;queries=[];}
export const db={async $transaction(callback:(tx:unknown)=>Promise<unknown>,options:unknown){
 if(failure)throw new Error('synthetic query failure');if(!options)throw new Error('missing query budget');
 return callback({$executeRaw:async(strings:TemplateStringsArray)=>{queries.push(strings.join(''));return 0;},
 $queryRaw:async(strings:TemplateStringsArray)=>{queries.push(strings.join(''));beforeReturn();return [observed];}});
}};
