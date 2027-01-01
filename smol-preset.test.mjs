import assert from 'node:assert/strict';
import {defaultsForModel,normalizeAdaptive,composeSystem,planTurn,adaptiveRequest,smolSamplingParams,PROMPTS} from './adaptive-dialogue.js';
const profile={context:4096,normal:128,support:192};
const history=Array.from({length:25},(_,i)=>[{role:'user',content:'My word '+i},{role:'assistant',content:'I heard '+i}]).flat();
let count=0;
for(const model of ['mini','smol360']){
 const d=defaultsForModel(model),test=(s,input='Hi!')=>{
  const plan=planTurn({settings:s,input,prior:history,level:'A1',topic:'Free talk',mode:'normal',profile});
  return {plan,q:adaptiveRequest(s,{profile,level:'A1',topic:'Free talk',prior:history,input,plan})};
 };
 assert.equal(d.persona,'custom');assert.equal(d.control,false);assert.equal(d.paramsEnabled,false);
 assert.equal(d.params.history,model==='mini'?2:5);assert.equal(test(d).q.included,d.params.history);
 assert.equal(test(d).plan.maxTokens,model==='mini'?48:64);
 assert.equal(test(d).q.options.messages.at(-1).content,'Hi!');
 assert.equal(test(d).plan.task,'');
 assert.equal(smolSamplingParams(d).penalty_repeat,model==='mini'?1:1.05);count+=8;
 const custom=normalizeAdaptive({...d,base:'My teaching prompt',personaText:'You are Ken.',extra:'Use Canadian English.',params:{...d.params,temperature:.65,history:15},smolSampling:{topP:.75,topK:25,repeatPenalty:1.2,maxTokens:96}});
 assert.equal(composeSystem(custom,'A1','Free talk'),'You are Ken. My teaching prompt Use Canadian English.');
 assert.equal(test(custom).plan.temperature,.65);assert.equal(test(custom).q.included,15);
 assert.equal(test(custom).plan.maxTokens,96);assert.deepEqual(smolSamplingParams(custom),{top_p:.75,top_k:25,penalty_repeat:1.2,penalty_last_n:64});
 assert.equal(composeSystem({...custom,persona:'none',base:'',extra:''},'A1','Free talk'),'');
 assert.ok(composeSystem({...custom,paramsEnabled:true},'A1','Free talk').includes('My teaching prompt'));
 const standard={...d,persona:'alex'};
 assert.ok(composeSystem(standard,'A1','Free talk').includes('Vancouver'));
 const controlled=test({...d,control:true},'What is your name?');assert.equal(controlled.q.options.messages.at(-1).content,'What is your name?');assert.ok(controlled.q.options.messages[0].content.includes('Current turn:'));
 const invalid=normalizeAdaptive({...d,smolSampling:{topP:2,topK:0,repeatPenalty:.1,maxTokens:17}});
 assert.deepEqual(invalid.smolSampling,{topP:1,topK:1,repeatPenalty:1,maxTokens:0});
 assert.deepEqual(smolSamplingParams({...d,condition:'N'}),{});count+=12;
}
for(const model of ['gemma','gemma31','lfm350','gemma270','qwen35','lite','standard','llama']){
 const d=defaultsForModel(model);assert.equal(d.smolSampling,undefined);assert.deepEqual(smolSamplingParams(d),{});count+=2;
}
console.log('Smol preset checks:',count,'passed');
