import {createHandler} from './lib/discover.mjs';
const makeResponse=()=>({statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(code){this.statusCode=code;return this},json(data){this.data=data;return this},end(){return this}});
const handler=createHandler();
// One live, bounded managed-policy request. Never force OpenRouter when the owner
// disabled it; provider fallback and the free cost guard are covered by unit tests.
const query='Recommend science-fiction movies released from 2015 through 2022, with IMDb ratings at least 7/10. Sort by rating. Use the structured catalog action.';
const req={method:'POST',headers:{origin:'https://to-shreds.github.io','content-type':'application/json'},body:{query,count:4,freeOnly:false,routingVersion:2,discoveryVersion:3,allowClarify:false}};
const res=makeResponse(),started=Date.now();
await handler(req,res);
const data=res.data,f=data?.filters;
const ok=res.statusCode===200&&data.kind==='catalog'&&Array.isArray(data.titles)&&data.titles.length===0&&f?.type==='movie'&&f.genre==='Sci-Fi'&&f.fromYear===2015&&f.toYear===2022&&f.minRating===7&&f.sort==='rating';
console.log('MANAGED STRUCTURED DISCOVERY CHECK '+(ok?'PASSED':'FAILED')+' '+JSON.stringify({provider:data?.provider||null,model:data?.model||null,kind:data?.kind||null,usage:data?.usage||{},elapsedMs:Date.now()-started,error:data?.error||null}));
if(!ok)throw Error('Managed structured discovery smoke request did not return the expected valid filters');
