// BYOK直接・専用中継と、招待制試用API。試用のGoogleキーはWorkerのSecretだけで管理する。
// 503のみ再試行する。429・認証エラーを連打しない。履歴やキーをエラーに含めない。
const MODELS=new Set(['gemma-4-26b-a4b-it','gemma-4-31b-it']);
const wait=(ms,signal)=>new Promise((resolve,reject)=>{
 if(signal?.aborted)return reject(new DOMException('Stopped','AbortError'));
 const stop=()=>{clearTimeout(timer);reject(new DOMException('Stopped','AbortError'));};
 const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);
 signal?.addEventListener('abort',stop,{once:true});
});
const clamp=(x,min,max,d)=>Number.isFinite(Number(x))?Math.min(max,Math.max(min,Number(x))):d;
export function providerBody(options,thinking='MINIMAL'){
 const system=[],contents=[];
 for(const m of options.messages||[]){
  if(typeof m.content!=='string'||!['system','user','assistant'].includes(m.role))throw Error('会話形式が不正です。');
  if(m.role==='system'){if(contents.length)throw Error('先頭の指示文が必要です。');system.push(m.content);continue;}
  const role=m.role==='assistant'?'model':'user';
  if(contents.at(-1)?.role===role)contents.at(-1).parts.push({text:m.content});
  else contents.push({role,parts:[{text:m.content}]});
 }
 if(contents[0]?.role!=='user'||contents.at(-1)?.role!=='user')throw Error('会話の話者順が不正です。');
 return {...(system.length?{systemInstruction:{parts:[{text:system.join('\n\n')}]}}:{}),contents,generationConfig:{temperature:clamp(options.temperature,0,1,.4),topP:clamp(options.top_p,0,1,.9),maxOutputTokens:Math.round(clamp(options.max_tokens,1,256,128))+(thinking==='HIGH'?512:0),thinkingConfig:{thinkingLevel:thinking==='HIGH'?'HIGH':'MINIMAL',includeThoughts:false}}};
}
function cleanText(v){return String(v||'').replace(/<\|channel>thought[\s\S]*?<channel\|>/gi,'').replace(/<think>[\s\S]*?<\/think>/gi,'').replace(/<\|channel>thought[\s\S]*$/i,'').replace(/<think>[\s\S]*$/i,'').replace(/<turn\|>/g,'').trim();}
function safeError(status,attempts,reason=''){
 const msg=reason==='API_KEY_INVALID'?'APIキーが無効です。AI Studioで作成したキーを確認してください。':reason==='API_KEY_SERVICE_BLOCKED'||reason==='API_KEY_HTTP_REFERRER_BLOCKED'||reason==='API_KEY_RESTRICTED'?'APIキーのサービス・ウェブサイト制限を確認してください。':({400:'リクエストの設定を確認してください。',401:'APIキーの認証に失敗しました。',403:'キーの権限・モデル利用条件を確認してください。',404:'指定モデルを利用できません。',429:'APIの利用上限に達しました。時間を置いて再送してください。',502:'中継先からGoogleへの通信に失敗しました。時間を置いて再試行してください。',503:'混雑しているようです。時間を置いて再試行してください。'})[status]||'Google APIへ接続できませんでした。';
 return Object.assign(Error('HTTP '+status+'：'+msg),{status,attempts,code:status===503?'provider_unavailable':'provider_error'});
}
export function cloudEngine(getKey,meter,model,settings={},fetcher=fetch,sleeper=wait){
 if(!MODELS.has(model))throw Error('未対応モデルです。');
 let stopped=false;
 return {backend:'google-gemma',exit:async()=>{stopped=true;},getNumThreads:()=>0,createChatCompletion:async options=>{
  const signal=options.abortSignal,key=getKey();if(stopped||!key)throw Error('APIキーを入力し、接続してください。');
  const body=providerBody(options,settings.thinking?.()||'MINIMAL');
  const requested=settings.route?.(),route=requested==='trial'?'trial':requested==='relay'?'relay':'direct';
  if(route==='trial'&&!settings.adultConfirmed?.())throw Error('成人の研究利用を確認してください。');
  const url=route==='trial'?'https://alex-api-route-probe.me-super2006.workers.dev/trial/gemma/'+model:route==='relay'?'https://alex-independent-research-044.exquisitedock512.chatgpt.site/api/gemma/'+model:'https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent';
  const tries=options.singleAttempt?1:Math.min(10,Math.max(1,Number(settings.attempts?.())||10));
  const attempts=[];
  await sleeper(500,signal);
  for(let i=0;i<tries;i++){
   if(stopped||signal?.aborted)throw new DOMException('Stopped','AbortError');
   if(settings.beforeSend)await settings.beforeSend(signal);
   // 試用版はWorkerが全利用者の回数制限を管理。端末メーターは表示専用。
   if(route!=='trial'&&meter?.snapshot().rpmLeft<=0)throw safeError(429,attempts);
   const id=globalThis.crypto?.randomUUID?.()||String(Date.now())+'-'+Math.random();
   if(meter)await meter.start(id);
   const start=performance.now();let resp;
   try{resp=await fetcher(url,{method:'POST',headers:route==='trial'?{'Content-Type':'application/json','Authorization':'Bearer '+key}:{'Content-Type':'application/json','x-goog-api-key':key},body:JSON.stringify(route==='trial'?{...body,adultConfirmed:true}:body),cache:'no-store',credentials:'omit',signal});}
   catch(e){if(signal?.aborted)throw e;throw Object.assign(Error(route==='direct'?'Googleの応答をブラウザで確認できませんでした（HTTP状態不明）。中継経路もお試しください。':'中継サーバーの応答を確認できませんでした（HTTP状態不明）。'),{code:'network_or_cors',attempts,route});}
   attempts.push({attempt:i+1,status:resp.status,ms:Math.round(performance.now()-start)});if(route==='trial')settings.onTrialAttempt?.();
   if(!resp.ok){
    if(route==='trial'&&resp.status!==503){const msg=resp.status===429?'試用枠の上限または一時停止中です。自分のAPIキーを設定してください。':resp.status===403?'招待コードを確認してください。':'試用APIへの接続に失敗しました。';throw Object.assign(Error('HTTP '+resp.status+'：'+msg),{status:resp.status,attempts,code:'trial_error'});}
    if(resp.status!==503||i+1>=tries){let reason='';try{const e=(await resp.json()).error;const r=e?.details?.find(d=>['API_KEY_INVALID','API_KEY_SERVICE_BLOCKED','API_KEY_HTTP_REFERRER_BLOCKED','API_KEY_RESTRICTED'].includes(d?.reason))?.reason;reason=r||'';}catch{}throw safeError(resp.status,attempts,reason);}
    const header=resp.headers.get('retry-after'),seconds=header!==null?Number(header):NaN;
    const delay=Number.isFinite(seconds)?Math.max(3000,seconds*1000):3000;
    if(delay>60000)throw safeError(503,attempts);
    settings.onRetry?.(i+1,tries,delay);await sleeper(delay,signal);continue;
   }
   if(route==='trial'){const n=resp.headers.get('X-Trial-Remaining');if(n!==null&&Number.isFinite(Number(n)))settings.onTrialRemaining?.(Number(n));}
   let data;try{data=await resp.json();}catch{throw Error('Googleから有効なJSON応答を取得できませんでした。');}
   if(route==='trial')settings.onTrialUsage?.(data.trialTokenUsage);
   const cand=data.candidates?.[0],u=data.usageMetadata||{};
   if(meter)await meter.complete(id,u.promptTokenCount);
   const text=cleanText((cand?.content?.parts||[]).filter(p=>!p.thought&&typeof p.text==='string').map(p=>p.text).join(''));
   if(!text)throw Error('Gemmaの可視応答を取得できませんでした。');
   return {choices:[{message:{content:text},finish_reason:cand.finishReason??null}],usage:{prompt_tokens:u.promptTokenCount??null,completion_tokens:u.candidatesTokenCount??null,prompt_tokens_details:{cached_tokens:u.cachedContentTokenCount??null},total_tokens:u.totalTokenCount??null},provider:{name:'Google Gemini API',route,model,modelVersion:data.modelVersion??null,thinkingLevel:body.generationConfig.thinkingConfig.thinkingLevel,thoughtTokenCount:u.thoughtsTokenCount??null,attempts}};
  }
 }};
}
export async function checkCloudStartup(engine,signal){return engine.createChatCompletion({messages:[{role:'system',content:'Reply only in one short English sentence.'},{role:'user',content:'Say hello.'}],max_tokens:32,temperature:0.1,top_p:0.9,abortSignal:signal});}
export async function probeMinimal(engine,signal){
 const t=performance.now(),r=await engine.createChatCompletion({messages:[{role:'user',content:'Say OK.'}],max_tokens:32,temperature:0.1,top_p:0.9,singleAttempt:true,abortSignal:signal});
 return {httpStatus:200,elapsedMs:Math.round(performance.now()-t),promptTokens:r.usage.prompt_tokens};
}
