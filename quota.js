// Browser-local measurement, not an authoritative Google project quota API.
// No prompts, responses, account identifiers or credentials are stored.
export const CAPS=Object.freeze({input:16000,rpm:30,rpd:14400});
export const QUOTA_KEY='alex-gemma-quota-v1';
export const pacificDay=now=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
export function advanceQuota(raw,now=Date.now()){
 const day=pacificDay(now),old=raw&&typeof raw==='object'?raw:{};
 const rolling=Array.isArray(old.rolling)?old.rolling.filter(r=>r&&typeof r.id==='string'&&Number.isFinite(r.at)&&r.at>now-60000&&r.at<=now+1000).map(r=>({id:r.id,at:r.at,tokens:Number.isFinite(r.tokens)&&r.tokens>=0?Math.floor(r.tokens):null})).slice(-180):[];
 return {day,daily:old.day===day&&Number.isFinite(old.daily)?Math.max(0,Math.floor(old.daily)):0,rolling};
}
export function startRequest(raw,id,now=Date.now()){
 const s=advanceQuota(raw,now);if(s.rolling.some(r=>r.id===id))return s;
 s.daily++;s.rolling.push({id,at:now,tokens:null});return s;
}
export function completeRequest(raw,id,inputTokens,now=Date.now()){
 const s=advanceQuota(raw,now);const r=s.rolling.find(r=>r.id===id);
 if(r&&typeof inputTokens==='number'&&Number.isFinite(inputTokens)&&inputTokens>=0){r.tokens=Math.floor(inputTokens);}
 return s;
}
export function quotaSnapshot(raw,now=Date.now()){
 const s=advanceQuota(raw,now),used=s.rolling.reduce((a,r)=>a+(r.tokens??0),0),unknown=s.rolling.filter(r=>r.tokens===null).length;
 return {day:s.day,used,inputLeft:Math.max(0,CAPS.input-used),rpmLeft:Math.max(0,CAPS.rpm-s.rolling.length),rpdLeft:Math.max(0,CAPS.rpd-s.daily),unknown};
}
export function createQuotaMeter(storage,refresh=()=>{},clock=()=>Date.now(),key=QUOTA_KEY){
 let memory=null;function read(){try{const raw=storage?.getItem(key);if(raw)return JSON.parse(raw);}catch{}return memory;}
 function write(s){memory=s;try{storage?.setItem(key,JSON.stringify(s));}catch{}refresh();}
 function mutate(fn){if(globalThis.navigator?.locks?.request)return navigator.locks.request(key,()=>write(fn(read())));write(fn(read()));return Promise.resolve();}
 return {snapshot:()=>quotaSnapshot(read(),clock()),start:id=>mutate(s=>startRequest(s,id,clock())),complete:(id,n)=>mutate(s=>completeRequest(s,id,n,clock()))};
}
