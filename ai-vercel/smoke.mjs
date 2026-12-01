import { createHandler } from './lib/discover.mjs';
if(!process.env.OPENROUTER_API_KEY)throw new Error('Required OpenRouter configuration missing');
const req={method:'POST',headers:{origin:'https://to-shreds.github.io','content-type':'application/json'},body:{query:'Identify the 1993 comedy about a TV weatherman reliving February 2. Give only one title.',count:1,freeOnly:false}};
const res={statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(code){this.statusCode=code;return this},json(data){this.data=data;return this},end(){return this}};
await createHandler()(req,res);
if(res.statusCode!==200||res.data.provider!=='openrouter'||!res.data.titles.some(t=>t.title.toLowerCase()==='groundhog day'&&t.year===1993&&t.type==='movie'))throw new Error('Unauthenticated free-only smoke request failed: '+(res.data?.error||'unexpected response'));
console.log('LIVE NO-CODE OPENROUTER CHECK PASSED: '+res.data.model);
