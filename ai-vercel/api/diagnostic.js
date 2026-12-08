import {authorized,createHandler} from "../lib/discover.mjs";
import {routingCall} from "../lib/routing-client.mjs";
const version="managed-ai-controls-v1";
const safe=s=>typeof s==="string"&&/^[a-zA-Z0-9_.:/ -]{1,160}$/.test(s)?s:null;
export function createDiagnostic({env=process.env,fetcher=fetch}={}){
 return async(req,res)=>{
  res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");
  if(req.method!=="POST")return res.status(405).json({error:"method_not_allowed"});
  if(!authorized(req.headers.authorization,env.ROUTING_SERVICE_TOKEN))return res.status(401).json({error:"unauthorized"});
  let b;try{b=typeof req.body==="string"?JSON.parse(req.body):req.body}catch{return res.status(400).json({error:"invalid_request"})}
  const policy=()=>routingCall(env.ROUTING_SERVICE_TOKEN,"policy","torbox",{},9000,fetcher);
  const base={version,deployment:env.VERCEL_URL??null};
  try{
   if(b?.action==="inspect"&&Array.isArray(b.features)&&b.features.length===1&&b.features[0]==="torbox")return res.status(200).json({...base,rows:[{feature:"torbox",ok:true,route:await policy()}]});
   if(b?.action!=="test"||b.feature!=="torbox"||!Number.isSafeInteger(b.revision))return res.status(400).json({error:"invalid_request"});
   const before=await policy();
   if(before.revision!==b.revision)return res.status(409).json({...base,ok:false,reason:"stale_policy"});
   if(!before.order.length)return res.status(200).json({...base,ok:false,skipped:true,reason:"disabled"});
   const out={code:0,value:null,setHeader(){},status(n){this.code=n;return this},json(v){this.value=v;return this},end(){return this}};
   // A fresh handler has an empty answer cache, so each test really calls a provider.
   const handler=createHandler({env,fetchFn:fetcher,logger:()=>{}});
   const start=Date.now();
   await handler({method:"POST",headers:{origin:"https://to-shreds.github.io","content-type":"application/json"},body:{query:"A family-friendly animated movie about animals",count:1,freeOnly:false,routingVersion:2}},out);
   const after=await policy(),v=out.value??{},valid=out.code===200&&Array.isArray(v.titles)&&v.titles.length>0;
   return res.status(200).json({...base,ok:valid&&after.revision===before.revision,revision:before.revision,feature:"torbox",httpStatus:out.code,provider:safe(v.provider),model:safe(v.model),cached:v.cached===true,elapsedMs:Date.now()-start,reason:after.revision!==before.revision?"configuration_changed_during_test":valid?"validated_sample":safe(v.diagnostic?.reason)??"sample_failed"});
  }catch{return res.status(200).json({...base,ok:false,reason:"test_unavailable"})}
 };
}
export default createDiagnostic();
