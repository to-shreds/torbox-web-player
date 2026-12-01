import {createHandler,callProvider,normalizeInput,FREE_BACKUPS} from './lib/discover.mjs';
if(!process.env.OPENROUTER_API_KEY)throw new Error('Required OpenRouter configuration missing');
const makeResponse=()=>({statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(code){this.statusCode=code;return this},json(data){this.data=data;return this},end(){return this}});
const handler=createHandler();
const queries=[
 ['Identify the 1993 comedy about a TV weatherman reliving February 2. Give only one title.',1,'Groundhog Day'],
 ['Recommend eight funny workplace comedy television series like The Office.',8,null],
 ['Recommend six suspenseful crime films featuring a clever detective, without spoilers.',6,null]
];
let successes=0;
for(const [query,count,expected] of queries){
  const req={method:'POST',headers:{origin:'https://to-shreds.github.io','content-type':'application/json'},body:{query,count,freeOnly:false}};
  const res=makeResponse();
  await handler(req,res);
  const ok=res.statusCode===200&&res.data.provider==='openrouter'&&res.data.titles.length>0&&(!expected||res.data.titles.some(t=>t.title.toLowerCase()===expected.toLowerCase()&&t.year===1993&&t.type==='movie'));
  console.log('LIVE FREE CHECK '+(ok?'PASSED':'FAILED')+' '+JSON.stringify({count,model:res.data?.model||null,results:res.data?.titles?.length||0,error:res.data?.error||null,diagnostic:res.data?.diagnostic||null}));
  if(ok)successes++;
}
// Explicitly exercise the second, zero-cost route in addition to normal requests.
try{
  const backup=await callProvider('openrouter',normalizeInput({query:'Identify the animated film about toys that come to life when humans are absent.',count:1,freeOnly:true}),{alternate:true,timeoutMs:26000});
  const ok=backup.titles.some(t=>t.title.toLowerCase()==='toy story'&&t.year===1995);
  console.log('LIVE FREE BACKUP CHECK '+(ok?'PASSED':'UNEXPECTED TITLE')+' '+JSON.stringify({model:backup.model,results:backup.titles.length}));
  if(ok)successes++;
}catch(error){console.log('LIVE FREE BACKUP CHECK FAILED '+String(error?.message||'UNKNOWN').slice(0,100))}
if(successes===0)throw Error('No real OpenRouter discovery smoke request succeeded');
console.log('LIVE FREE CHECK TOTAL '+successes+'/4');
