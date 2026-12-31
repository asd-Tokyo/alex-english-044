// 比較実験専用の間隔制御・集計。通常会話の推論速度や制御条件は変更しない。
export function waitAbort(ms,signal){
 if(signal?.aborted)return Promise.reject(new DOMException('Stopped','AbortError'));
 return new Promise((resolve,reject)=>{const stop=()=>{clearTimeout(t);reject(new DOMException('Stopped','AbortError'));};const t=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);signal?.addEventListener('abort',stop,{once:true});});
}
export function makePacer({interval=3500,now=()=>performance.now(),wait=waitAbort}={}){
 let last=-Infinity;
 return async signal=>{const delay=Math.max(0,interval-(now()-last));if(delay)await wait(delay,signal);if(signal?.aborted)throw new DOMException('Stopped','AbortError');last=now();};
}
export const recordKey=r=>[r.repetition,r.caseId,r.condition].join('|');
export function summarizeComparison(records){
 const summary={};
 for(const r of records){
  const c=summary[r.condition]??={registered:0,completed:0,errors:0,llm:0,direct:0,fallback:0,suppressRequired:0,suppressMet:0,optionalQuestionScenes:0,optionalQuestionReplies:0,questionReplies:0,japaneseSupportScenes:0,japaneseScriptPresent:0,bySource:{}};
  c.registered++;if(r.status!=='complete'){c.errors++;continue;}c.completed++;
  const t=r.trace||{},src=t.fallback?'fallback':t.calls===0?'direct':'llm';c[src]++;
  const bucket=c.bySource[src]??={count:0,suppressRequired:0,suppressMet:0};bucket.count++;
  const q=t.questionState||{},expected=q.expectedAllowance??q.allowance;
  if(t.outputAudit?.japaneseSupportExpected){c.japaneseSupportScenes++;if(t.outputAudit.japaneseScriptPresent)c.japaneseScriptPresent++;}
  if(Number.isInteger(t.outputAudit?.questionCount)){if(t.outputAudit.questionCount>0)c.questionReplies++;if(expected>0){c.optionalQuestionScenes++;if(t.outputAudit.questionCount>0)c.optionalQuestionReplies++;}}
  if(expected===0){c.suppressRequired++;bucket.suppressRequired++;if(t.outputAudit?.questionCount===0){c.suppressMet++;bucket.suppressMet++;}}
 }
 for(const c of Object.values(summary)){c.suppressionRate=c.suppressRequired?c.suppressMet/c.suppressRequired:null;c.optionalQuestionRate=c.optionalQuestionScenes?c.optionalQuestionReplies/c.optionalQuestionScenes:null;}
 return summary;
}
export function summarizeSequential(records){
 const groups={};
 for(const r of records){if(r.status!=='complete')continue;const group=groups[r.condition]??={};const n=group[r.repetition]??={turns:0,questions:0,suppressRequired:0,suppressMet:0,llm:0,direct:0,fallback:0};n.turns++;const t=r.trace||{};n.questions+=t.outputAudit?.questionCount>0?1:0;const q=t.questionState||{};if((q.expectedAllowance??q.allowance)===0){n.suppressRequired++;if(t.outputAudit?.questionCount===0)n.suppressMet++;}n[t.fallback?'fallback':t.calls===0?'direct':'llm']++;}
 const out={};for(const [cond,g] of Object.entries(groups)){const samples=Object.values(g).filter(s=>s.turns===10);const stats=vals=>{if(!vals.length)return null;const mean=vals.reduce((a,b)=>a+b,0)/vals.length;return {mean,sd:vals.length>1?Math.sqrt(vals.reduce((a,b)=>a+(b-mean)**2,0)/(vals.length-1)):null,min:Math.min(...vals),max:Math.max(...vals)};};out[cond]={completeRepetitions:samples.length,questionReplies:stats(samples.map(s=>s.questions)),suppressionRate:stats(samples.filter(s=>s.suppressRequired).map(s=>s.suppressMet/s.suppressRequired)),samples};}
 return out;
}
