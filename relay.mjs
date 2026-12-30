// GitHub PagesからGoogleへ送るための限定HTTPS中継。
// 利用者自身のAPIキーを一回のリクエストにだけ使用する。秘密の共有キーは存在しない。
// ログ・DB・キャッシュ・Workers AIは使わない。Googleの利用枠/利用条件は変えない。
const ORIGINS=new Set(['https://asd-tokyo.github.io','https://alex-independent-research-044.exquisitedock512.chatgpt.site']);
const MODELS=new Set(['gemma-4-26b-a4b-it','gemma-4-31b-it']);
const ROOT='/api/gemma/';
function headers(origin){
 return {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin','X-Content-Type-Options':'nosniff',...(ORIGINS.has(origin)?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'content-type,x-goog-api-key','Access-Control-Expose-Headers':'retry-after','Access-Control-Max-Age':'600'}:{})};
}
const json=(origin,status,data,extra={})=>new Response(JSON.stringify(data),{status,headers:{...headers(origin),...extra}});
function erro(origin,status,message,reason=''){return json(origin,status,{error:{status:reason,message,details:reason?[{reason}]:[]}});}
const safeReasons=new Set(['API_KEY_INVALID','API_KEY_SERVICE_BLOCKED','API_KEY_HTTP_REFERRER_BLOCKED','API_KEY_RESTRICTED','PERMISSION_DENIED','UNAVAILABLE','RESOURCE_EXHAUSTED','INVALID_ARGUMENT','NOT_FOUND','UNAUTHENTICATED']);
export async function relay(request,fetcher=fetch){
 const origin=request.headers.get('Origin')||'';
 if(!ORIGINS.has(origin))return erro('',403,'Origin not allowed');
 const path=new URL(request.url).pathname,model=path.slice(ROOT.length);
 if(!path.startsWith(ROOT)||!MODELS.has(model))return erro(origin,404,'Model not supported');
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:headers(origin)});
 if(request.method!=='POST')return erro(origin,405,'POST required');
 const key=(request.headers.get('x-goog-api-key')||'').trim();
 if(!key||key.length>512||/\s/.test(key))return erro(origin,400,'API key required','API_KEY_INVALID');
 if(!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json'))return erro(origin,415,'JSON required');
 const reader=request.body?.getReader();if(!reader)return erro(origin,400,'Request body required');
 const chunks=[];let bytes=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>128000){await reader.cancel();return erro(origin,413,'Request too large');}chunks.push(value);}}catch{return erro(origin,400,'Invalid request body');}
 let body;try{body=JSON.parse(await new Blob(chunks).text());}catch{return erro(origin,400,'Invalid JSON');}
 if(!body||!Array.isArray(body.contents)||!body.contents.length||body.contents.length>100||!body.generationConfig||typeof body.generationConfig!=='object')return erro(origin,400,'Invalid request configuration');
 // リクエストはテキストのみ。このアプリ以外の任意のGoogle API操作を許さない。
 const partsAllowed=parts=>Array.isArray(parts)&&parts.length>0&&parts.every(p=>p&&typeof p.text==='string'&&Object.keys(p).every(k=>k==='text'));
 if(body.contents.some(c=>!['user','model'].includes(c.role)||!partsAllowed(c.parts))||(body.systemInstruction&&!partsAllowed(body.systemInstruction.parts)))return erro(origin,400,'Text only');
 const g=body.generationConfig,limit=Number(g.maxOutputTokens);
 if(!Number.isInteger(limit)||limit<1||limit>768)return erro(origin,400,'Output limit exceeded');
 const forward={contents:body.contents.map(c=>({role:c.role,parts:c.parts.map(p=>({text:p.text}))})),...(body.systemInstruction?{systemInstruction:{parts:body.systemInstruction.parts.map(p=>({text:p.text}))}}:{}),generationConfig:{temperature:g.temperature,topP:g.topP,maxOutputTokens:limit,thinkingConfig:{thinkingLevel:g.thinkingConfig?.thinkingLevel==='HIGH'?'HIGH':'MINIMAL',includeThoughts:false}}};
 let response;try{response=await fetcher('https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent',{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},body:JSON.stringify(forward),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(45000)});}catch{return erro(origin,502,'Google upstream connection unavailable');}
 if(!response.ok){
  let reason='';try{const e=(await response.json()).error;const code=e?.details?.find(d=>safeReasons.has(d?.reason))?.reason||e?.status;if(safeReasons.has(code))reason=code;}catch{}
  // 上流エラーの自由文はキーや会話を含む可能性があるため転送しない。
  const retry=response.headers.get('retry-after');return json(origin,response.status,{error:{status:reason,message:'Google API HTTP '+response.status,details:reason?[{reason}]:[]} },retry?{'Retry-After':retry}:{});
 }
 let result;try{result=await response.json();}catch{return erro(origin,502,'Google response was not valid JSON');}
 // 思考・ツール応答その他のデータは渡さず、生成文と利用量だけを返す。
 const candidates=(result.candidates||[]).slice(0,1).map(c=>({finishReason:c.finishReason,content:{parts:(c.content?.parts||[]).filter(p=>!p.thought&&typeof p.text==='string').map(p=>({text:p.text}))}}));
 const u=result.usageMetadata||{};
 return json(origin,200,{candidates,usageMetadata:{promptTokenCount:u.promptTokenCount,candidatesTokenCount:u.candidatesTokenCount,cachedContentTokenCount:u.cachedContentTokenCount,totalTokenCount:u.totalTokenCount,thoughtsTokenCount:u.thoughtsTokenCount},modelVersion:result.modelVersion});
}
