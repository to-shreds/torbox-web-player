import {createHandler} from './lib/discover.mjs';
const makeResponse=()=>({statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(code){this.statusCode=code;return this},json(data){this.data=data;return this},end(){return this}});
const handler=createHandler();
// One live request using the managed route. The API accepts several valid
// actions; exact catalog-only filter queries are handled locally in the app.
const query='Recommend one science-fiction film about a time loop, without spoilers.';
const req={method:'POST',headers:{origin:'https://to-shreds.github.io','content-type':'application/json'},body:{query,count:1,freeOnly:false,routingVersion:2,discoveryVersion:3,allowClarify:false}};
const res=makeResponse(),started=Date.now();
await handler(req,res);
const data=res.data;
const ok=res.statusCode===200&&data.kind==='recommend'&&Array.isArray(data.titles)&&data.titles.length===1&&typeof data.message==='string';
console.log('MANAGED DISCOVERY CHECK '+(ok?'PASSED':'FAILED')+' '+JSON.stringify({provider:data?.provider||null,model:data?.model||null,kind:data?.kind||null,usage:data?.usage||{},elapsedMs:Date.now()-started,error:data?.error||null}));
if(!ok)throw Error('Managed discovery smoke request did not return a valid recommendation');
