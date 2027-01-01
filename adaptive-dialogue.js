// v0.4.7 — model-specific conversation configuration, planning and audits.
// These rules describe observed behavior, not the model's internal reasoning.
import {defaults as legacyDefaults,normalizeSettings as legacyNormalize,LEVEL_SETTINGS,PERSONA} from './research-config.js?v=0.4.4r6';
import {estimateTokens} from './context-window.js?v=0.4.2';
import {englishWords,questionCount} from './conversation.js?v=0.4.2';
export const PROMPTS=Object.freeze({
 G:'Be a friendly English conversation partner, not an interviewer. Answer the learner\'s actual question or request first. React to one concrete detail; share a relevant thought or example. Accept different opinions. Make natural topic changes. Use English for ordinary conversation, even if the learner writes Japanese. Translate or use Japanese only when explicitly requested or when the selected support mode calls for it. On misunderstanding, acknowledge the specific problem and clarify it simply. Keep replies short. Follow the current level and question allowance. Follow the current fictional persona, if supplied. Do not invent facts, claim access to unavailable tools, or repeat yourself. Correct only when requested or needed for understanding. Return only the conversational reply.',
 Q:'Be a friendly English chat partner. Answer the learner\'s question first. React to their actual meaning. Use short, easy English. Do not repeat yourself. Use the given character facts. Do not invent facts. Use Japanese only for requested support. Follow the current task. Reply only with the answer.',
 S360:'Respond naturally in short English. Answer questions directly. When referring to the user, use you and your. Follow a new topic when requested.',
 L350:'Answer the learner directly in simple English. Use the supplied facts, and do not invent. Respond to the latest message. Give an example or translation when asked. Output one brief conversational reply.',
 G270:'You are an English chat partner. Answer the question in easy English. If asked, explain or translate. Use only the supplied character facts. Reply briefly, without labels.',
 Q35:'Have a natural English conversation. Answer the user’s intent first. Respond to one specific detail. Use the supplied persona consistently. Explain simply when asked. Output only the final reply, not reasoning.',
 QL:'Answer the learner’s actual question in easy English. Give a specific, short reply. Use only the supplied facts. Explain or translate when asked. No other text.',
 QS:'Be a friendly English conversation partner. Answer requests first. Respond to one detail and share a relevant thought. Use the supplied character facts. Clarify or translate when asked. Reply only as the conversation partner.',
 LL:'Chat with the learner in short natural English. Answer their question first, then react to one detail. Keep the given persona consistent. Clarify when asked. Return only your reply.',
 S:'Reply to the latest message in one or two short, natural English sentences.'
});
// 超小型3モデルは、予備試行で再生成による改善が安定せず、初期値をOFFとする。
// ONに切り替えれば従来と同じ比較試験ができる。
export const PROFILES=Object.freeze({
 G:{label:'Gemma・自由会話',temperature:.4,control:false,max:[128,128,160,224,224],support:192},
 Q:{label:'Qwen系・短文と意図補助',temperature:.3,control:true,max:[64,80,96,128,128],support:96},
 S:{label:'SmolLM2 135M・軽量英会話',temperature:.2,control:false,max:[48,56,64,96,96],support:64,history:2},
 S360:{label:'SmolLM2 360M・話者区別',temperature:.25,control:false,max:[64,80,96,112,128],support:96,history:3},
 L350:{label:'LFM2.5 350M・直接応答',temperature:.1,control:true,max:[64,80,96,112,128],support:96,history:3},
 G270:{label:'Gemma 3 270M・短い明示指示',temperature:.2,control:false,max:[48,64,80,96,112],support:80,history:2},
 Q35:{label:'Qwen3.5 0.8B・非思考対話',temperature:.3,control:true,max:[96,112,128,160,192],support:128,history:5},
 QL:{label:'Qwen2.5 0.5B・短文と意図補助',temperature:.25,control:true,max:[64,80,96,112,128],support:96,history:3},
 QS:{label:'Qwen2.5 1.5B・文脈対話',temperature:.35,control:true,max:[80,96,128,160,192],support:128,history:5},
 LL:{label:'Llama 3.2 1B・英語対話',temperature:.3,control:true,max:[80,96,112,144,160],support:112,history:4}
});
// 私はクラウド版Gemma 4と端末内Gemma 3を取り違えないよう、モデルIDを明示して分類する。
const MODEL_PROFILES=Object.freeze({gemma:'G',gemma31:'G',mini:'S',smol360:'S360',lfm350:'L350',gemma270:'G270',qwen35:'Q35',lite:'QL',standard:'QS',llama:'LL'});
export function profileFor(model){return MODEL_PROFILES[String(model).toLowerCase()]||'Q';}
const optimizedLocal=s=>s.profileId!=='G'&&!s.condition;
export const isSmolProfile=k=>k==='S'||k==='S360';
// 小型モデルは長い教育指示より、短い会話指示とモデル別の推論条件を優先する。
// 生成設定を教育的パラメーターのON/OFFと分離し、JS OFFでも利用者が調整できる。
const SMOL_SAMPLING=Object.freeze({
 S:Object.freeze({topP:.9,topK:40,repeatPenalty:1.0,maxTokens:0}),
 S360:Object.freeze({topP:.9,topK:40,repeatPenalty:1.05,maxTokens:0})
});
const smolNumber=(v,lo,hi,d)=>v===undefined||v===null||v===''||!Number.isFinite(Number(v))?d:Math.max(lo,Math.min(hi,Number(v)));
function normalizeSmolSampling(v,k){
 const d=SMOL_SAMPLING[k];
 return {topP:smolNumber(v?.topP,.1,1,d.topP),topK:Math.round(smolNumber(v?.topK,1,100,d.topK)),repeatPenalty:smolNumber(v?.repeatPenalty,1,1.3,d.repeatPenalty),maxTokens:[0,32,48,64,96,128,192].includes(Number(v?.maxTokens))?Number(v.maxTokens):d.maxTokens};
}
// Wllama 4.0のSamplingParams名は penalty_repeat（repeat_penalty ではない）。
// 比較条件や他モデルでは従来の生成設定をそのまま使う。
export function smolSamplingParams(settings){
 if(!isSmolProfile(settings.profileId)||settings.condition||settings.legacy)return {};
 const v=normalizeSmolSampling(settings.smolSampling,settings.profileId);
 return {top_p:v.topP,top_k:v.topK,penalty_repeat:v.repeatPenalty,penalty_last_n:64};
}
const shortProfile=s=>optimizedLocal(s)&&['S','S360','L350','G270','QL'].includes(s.profileId);
export function defaultsForModel(model='gemma'){
 const profileId=profileFor(model),p=PROFILES[profileId],d=legacyDefaults();
 const smol=isSmolProfile(profileId);
 return {...d,modelKey:model,profileId,base:PROMPTS[profileId],control:p.control,autoLimits:true,questionRetry:false,params:{...d.params,temperature:p.temperature,...(smol?{history:profileId==='S'?2:5}:{})},...(smol?{persona:'custom',personaText:profileId==='S'?'You are Alex, a friendly English conversation partner.':'You are Alex, a friendly Canadian chat partner.',smolSampling:{...SMOL_SAMPLING[profileId]}}:{})};
}
export function normalizeAdaptive(v={},model=v.modelKey||'gemma'){
 const d=defaultsForModel(model);
 return {...legacyNormalize({...d,...v,params:{...d.params,...v.params}}),modelKey:model,profileId:d.profileId,condition:v.condition||null,autoLimits:v.autoLimits!==false,questionRetry:v.questionRetry===true,...(isSmolProfile(d.profileId)?{smolSampling:normalizeSmolSampling(v.smolSampling,d.profileId)}:{})};
}
export function effectiveLimits(settings,level){
 const p=settings.params,[words,sentence]=LEVEL_SETTINGS[level]||LEVEL_SETTINGS.A1,custom=settings.paramsEnabled&&p.formatOn;
 return {words:custom&&!settings.autoLimits?p.words:words,sentence:custom&&!settings.autoLimits?p.sentence:sentence,streak:custom?p.streak:2,frequency:custom?p.questions:'balanced'};
}
const conditional=(s,group)=>s.paramsEnabled&&s.params[group];
export function composeSystem(settings,level='A1',topic='Free talk'){
 const s=normalizeAdaptive(settings),p=s.params,k=s.profileId;
 // 教員の自由編集（空欄も含む）を尊重。モデルの内蔵デフォルトに置き換えない。
 // 人格なし＋基本・追加指示なしなら、system文字列も空にする。
 if(isSmolProfile(k)&&!s.condition&&!s.paramsEnabled){
  const persona=s.persona==='alex'?'You are Alex, 24, Canadian. You live in Vancouver, work in IT, studied in Japan, and like miso ramen, sci-fi, J-pop, K-pop, games and cameras.':s.persona==='custom'?s.personaText.trim():'';
  return [persona,s.base.trim(),s.base===PROMPTS[k]&&level!=='A1'?'Use '+level+' English.':'',topic!=='Free talk'&&s.base===PROMPTS[k]?'Topic: '+topic+'.':'',s.extra.trim()].filter(Boolean).join(' ');
 }
 // 小型モデルへの標準指示は簡潔にする。研究条件・カスタム指示・明示的な
 // パラメーター設定では、それぞれの指示内容を保つ。
 if(shortProfile(s)&&!s.paramsEnabled&&s.base===PROMPTS[k]&&!s.extra.trim()&&s.persona!=='custom'){
  const personaLine=s.persona==='alex'?'You are Alex, a fictional Canadian friend, 24. You live in Vancouver, work in IT, studied in Japan, and like miso ramen, sci-fi, J-pop, K-pop, games and cameras.':'No fictional persona. Do not invent biography.';
  const limits=effectiveLimits(s,level);
  return [personaLine,s.base,'Level '+level+', '+limits.words+' words max; short sentences.'+(topic==='Free talk'?'':' Topic: '+topic+'.'),'Use English. Japanese only on request. Correct only on request or blocked meaning. No web access or private information.'].join('\n');
 }
 const parts=['You cannot browse the web in this conversation. Do not claim a search or invent evidence. Do not request private personal information.'];
 const persona=s.persona==='alex'?(k==='G'?PERSONA:'Alex, fictional Canadian friend, 24, Vancouver, IT, studied in Japan; likes miso ramen, sci-fi, J-pop, K-pop, games, cameras.'):s.persona==='custom'&&s.personaText.trim()?s.personaText:'No fictional persona is assigned. Do not invent personal biographical facts.';
 parts.push(persona);
 let base=s.base;
 // Remove overlapping default instructions only if unedited; teacher-authored text is preserved verbatim.
 if(base===PROMPTS[k]&&s.paramsEnabled){
  if(p.formatOn)base=base.replace('Keep replies short. Follow the current level and question allowance.','').replace('Use short, easy English.','').replace('Be brief.','');
  if(p.supportOn)base=base.replace('Translate or use Japanese only when explicitly requested or when the selected support mode calls for it.','').replace('On misunderstanding, acknowledge the specific problem and clarify it simply.','').replace('Correct only when requested or needed for understanding.','').replace('Use Japanese only for requested support.','');
  if(p.styleOn)base=base.replace('React to one concrete detail; share a relevant thought or example. Accept different opinions. Make natural topic changes.','').replace('React to their actual meaning.','');
 }
 if(base.trim())parts.push(base);
 const limits=effectiveLimits(s,level);
 parts.push('Conversation level: '+level+'. Initial topic: '+topic+'.');
 if(!s.paramsEnabled||p.formatOn){
  parts.push('Max '+limits.words+' English words, '+limits.sentence+' per sentence. '+(limits.frequency==='off'||limits.streak===0?'No follow-up questions.':('At most one question. Avoid questions after '+limits.streak+' consecutive question replies. Frequency: '+limits.frequency+'.')));
 }
 if(level==='B1'&&k==='G'&&!conditional(s,'formatOn'))parts.push('Usually 20–35 words, one or two sentences.');
 if(conditional(s,'styleOn'))parts.push('Specific reaction: '+p.reaction+'. Self-disclosure: '+p.disclosure+'. Humor: '+p.humor+'. Associations: '+p.association+'. '+(p.styleNote.trim()||''));
 if(conditional(s,'supportOn'))parts.push('Correction: '+({none:'only on request',meaning:'correct explicitly only on request or if meaning is blocked; if meaning is clear, respond naturally and use the correct form in context',frequent:'correct important errors gently'}[p.correction])+'. On confusion: '+({rephrase:'rephrase simply in English',example:'give a short example',japanese:'give brief Japanese help when confused',automatic:'choose a simple explanation; use Japanese only if needed for explicit understanding difficulty'}[p.repair])+'. Support: '+({hint:'give a word hint',step:'word, starter, full example only as needed',full:'give a complete example if requested'}[p.support])+'. '+p.supportNote);
 // Ordinary Japanese is not a translation request even on the smallest model.
 if(k!=='G'&&!conditional(s,'supportOn'))parts.push('Correct only on request or if meaning is blocked.');
 if(k==='S'||conditional(s,'supportOn'))parts.push('Use English for ordinary conversation. Japanese input is not a translation request. No unsolicited Japanese translation.');
 if(conditional(s,'topicOn'))parts.push('Topic: '+({free:'follow natural changes',focus:'follow current topic and explicit changes',lesson:'stay near the lesson; bridge back naturally'}[p.topicPolicy])+'. '+(p.expressions.trim()&&p.reuse!=='off'?'Target expressions ('+p.reuse+'): '+p.expressions:''));
 if(s.extra.trim())parts.push('Teacher instructions: '+s.extra.trim());
 return parts.filter(x=>x.trim()).join('\n\n');
}
// Strip quoted questions using the existing question detector, and ignore a parenthetical
// Japanese translation when an English question already appears outside it.
export function conversationalQuestions(reply){
 const t=String(reply||'');const outside=t.replace(/[（(][^）)\n]*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}][^）)\n]*[）)]/gu,'');
 return questionCount(outside)>0?questionCount(outside):questionCount(t);
}
export function consecutiveQuestions(prior){
 let n=0;for(let i=prior.length-1;i>=0;i--){if(prior[i].role!=='assistant')continue;if(!conversationalQuestions(prior[i].content))break;n++;}return n;
}
const lastOf=(prior,role)=>[...prior].reverse().find(x=>x.role===role)?.content||'';
const norm=s=>String(s||'').toLowerCase().replace(/[’]/g,"'").trim();
export function detectIntent(input,prior=[],mode='normal'){
 const x=norm(input),last=lastOf(prior,'assistant');
 const clauses=x.split(/[.!。！？?]+/).map(v=>v.trim()).filter(Boolean);
 const questions=clauses.filter(v=>/^(?:can|could|do|does|are|is|will|would|what|where|who|when|how|which|please)\b|(?:できますか|ですか|ますか|教えて|検索して|調べて)$/.test(v));
 if(questions.some(v=>/^(?:(?:can|could|do|will|would) you|please)\b.{0,55}(?:access|browse|search|retrieve).{0,40}(?:internet|web|the net|online)|^(?:can|could|do|will|would) you\b.{0,45}(?:internet|web).{0,30}(?:access|search)|ネット.{0,12}(?:検索|接続)(?:でき|して|可能)/i.test(v)))return 'capability';
 if(/(?:stick to|only use|use only|speak only) english\b|英語だけ|英語のみ/.test(x))return 'english_only';
 if(/(?:^|\b)you (?:speak|talk) (?:a lot|alot|too much)|(?:you|your (?:reply|answer|message|sentence)s?)(?: is| are|'re)? too (?:long|wordy)|^too (?:long|wordy)[.!]?$|(?:keep it|answer|reply) (?:short|shorter)|shorter please|^(?:長すぎ|長い)[。!！]?$|短くして|(?:返事|回答|説明|応答).{0,10}(?:長すぎ|長い)|そんなに長い返事/.test(x))return 'shorter';
 if(/^(?:sorry[,.]? ?|pardon[,.?]? ?)?(?:please |can you |could you |will you )?(?:say|repeat|speak|talk)\b.{0,25}(?:again|slowly|once more)|^(?:please )?repeat\b|もう(?:一度|一回)(?:$|[。、 ]|言|話|お願)|ゆっくり(?:$|[。 ]|言|話|お願)/.test(x)&&last)return /slowly|ゆっくり/.test(x)?'slower':'repeat';
 if(/(?:how do (?:you|i) say|how to say).+in english|英語で(?:何|なん|どう)(?:と|言)|英訳して/.test(x))return 'translation';
 // A report about using Japanese is not a request for Japanese assistance.
 if(clauses.some(v=>/^(?:(?:please|sorry)\s*[, ]*|(?:can|could|would|will) you\s+)*(?:(?:explain|say|tell|help|answer|speak|write|put).{0,45}(?:in|into) japanese|translate.{0,45}(?:to|into|in) japanese|in japanese(?: please)?|japanese please)(?:,? please)?$|^(?:(?:それ|これ|その意味|この意味|前の文|今の文|その文)を)?日本語(?:で|に)(?:(?:助け|説明|教え|訳|言|話)(?:て|して|って|してほしい|してください|して下さい|てもらえますか|てくれますか)|お願い(?:します)?|説明をお願い(?:します)?|できますか)$/.test(v)))return 'japanese';
 if(/what does .+ mean|(?:what (?:do you mean by|is the meaning of)|meaning of).+|(?:の意味|って何)/.test(x))return 'vocabulary';
 if(/\bi mean\b|not what i (?:asked|meant)|you (?:are|'re) (?:totally )?(?:off|wrong)|you missed|that's not (?:what|right|correct|it\b)|^(?:いや|いえ|ううん)?[、, ]*(?:違う|違います|そうじゃ)/.test(x)&&last)return 'repair';
 if(/(?:don't|do not|can't|cannot) understand(?: (?:you|it|this|that|your \w+|the (?:question|word|words|sentence|meaning)))?[.! ]*$|^(?:it|this|that|your english|the (?:question|word|sentence))(?:'s| is) too difficult|what do you mean|i don't know how|i don.t know what to say|^(?:(?:意味|英語|質問)(?:が|は))?(?:全然|よく)?(?:わから|分から)|難しすぎ|理解できない/.test(x)||mode==='help')return 'clarify';
 if(/(?:give|suggest|choose).{0,15}topic|what (?:should|can) we talk about|話題を/.test(x))return 'topic_suggest';
 if(/(?:let's|lets|let us|i want to) talk about|how about (?!you\b|your\b|yours\b|yourself\b)|について話そう/.test(x))return 'topic_change';
 if(questions.some(v=>/^(?:(?:where|what|who|when|how|is|are|do|does|can)\b|最新|現在の店舗).*(?:newest|latest|recent|today|currently|right now).{0,30}(?:shop|news|weather|price|information)|^(?:where|what|who|when|how|is|are|do|does|can)\b.*(?:shop|store).{0,25}(?:open now|latest)|^(?:what|how)\b.*weather.{0,20}(?:today|now)|最新|現在の店舗/.test(v)))return 'current_fact';
 if(/(?:^|[.!。]\s*)(?:how|what) about (?:you|your|yours|yourself)\b|\?|^(?:hello[.!]?\s+)?(?:who|where|when|what|why|how|which|do|did|are|is|can|could|have|has|would)\b|[？]|(?:ですか|ますか|ある？|好き？)$/.test(x))return 'question';
 return 'chat';
}
export function knownFact(input,settings,prior,kind,topic){
 const x=norm(input),prev=norm(lastOf(prior,'user'));
 if(kind==='capability')return {text:"I can't browse the web in this chat.",source:'capability_fact'};
 if(kind==='current_fact')return {text:"I don't have live information about that.",source:'capability_fact'};
 if(kind==='repeat'||kind==='slower')return lastOf(prior,'assistant')?{text:lastOf(prior,'assistant'),source:'prior_reply'}:null;
 if(kind==='shorter')return {text:"Sorry! I'll keep it short.",source:'support_template'};
 if(kind==='english_only')return {text:"Sure. I'll use only English.",source:'support_template'};
 if(settings.profileId==='G')return null;
 if(kind==='translation'&&/映画館/.test(x))return {text:'Movie theater. I went to the movie theater.',source:'vocabulary_fact'};
 if(kind==='topic_suggest')return {text:'We can talk about food, movies, or games.',source:'support_template'};
 // A known answer must match the explicit question. No Alex facts for none/custom.
 if(settings.persona==='alex'&&['question','repair'].includes(kind)){
  if(/(?:what|which|favorite|favourite).{0,25}(?:flavo[u]?r|kind|type|ramen).{0,35}(?:ramen|like|prefer|favorite|favourite)|(?:what|which) ramen (?:do you like|do you prefer)|(?:favorite|favourite) ramen/.test(x)||kind==='repair'&&/flavo[u]?r/.test(x)&&/ramen/.test(prev))return {text:'I like miso ramen.',source:'persona_fact'};
  if(/(?:^|\b)who are you\b|what is your name/.test(x))return {text:"I'm Alex, a friend from Canada.",source:'persona_fact'};
  if(/where (?:do you live|are you from)/.test(x))return {text:/from/.test(x)?'I am from Canada.':'I live in Vancouver.',source:'persona_fact'};
  if(/how old are you/.test(x))return {text:'I am 24 years old.',source:'persona_fact'};
  if(/do you know ramen/.test(x))return {text:'Yes! I like miso ramen.',source:'persona_fact'};
  if(/what (?:kind of )?movies do you like|favorite movie genre|favourite movie genre/.test(x))return {text:'I like science fiction movies.',source:'persona_fact'};
  if(/what (?:kind of )?music do you like/.test(x))return {text:'I like J-pop and K-pop.',source:'persona_fact'};
  if(/what (?:is your job|do you do for work)|where do you work/.test(x))return {text:'I work in IT.',source:'persona_fact'};
 }
 return null;
}
// 複合質問や教師の独自設定を定型文で遮らない。既知の人物情報など、
// 単独の明確な問いと一致する場合だけ直接応答を許す。
function localDirect(input,s,prior,kind,topic){
 if(s.base!==PROMPTS[s.profileId]||s.extra.trim()||s.persona==='custom'||s.paramsEnabled)return null;
 const x=norm(input).replace(/[.!?。！？]+$/,'').trim();
 if(['repeat','slower'].includes(kind)&&/^(?:(?:please|can you|could you)\s+)?(?:repeat(?: that| it)?|say (?:that|it) again|speak slowly|もう(?:一度|一回)(?:言って|お願い)?|ゆっくり(?:言って|お願い)?)$/.test(x))return knownFact(input,s,prior,kind,topic);
 if(kind==='capability'&&/^(?:can|could|do) you (?:browse|search|access) (?:the )?(?:web|internet)$/.test(x))return knownFact(input,s,prior,kind,topic);
 if(kind!=='question'||s.persona!=='alex')return null;
 if(!/^(?:who are you|what is your name|where (?:do you live|are you from)|how old are you|what (?:is your job|do you do for work)|what (?:kind of )?(?:movies|music) do you like|what (?:kind|type|flavor) of ramen do you like|what ramen do you like|what is your favorite ramen)$/.test(x))return null;
 return knownFact(input,s,prior,kind,topic);
}
export function resolveActiveTopic(selected,state,input){
 const base=state?.selected===selected?state.topic:selected;
 if(detectIntent(input)!=='topic_change')return base||'Free talk';
 const x=norm(input);
 if(/ramen|food|pizza|cooking|restaurant|食べ物|ラーメン/.test(x))return 'Food';
 if(/movies?|films?|cinema|映画/.test(x))return 'Movies';
 if(/music|songs?|音楽/.test(x))return 'Music';
 if(/games?|ゲーム/.test(x))return 'Games';
 if(/school|class|学校/.test(x))return 'School life';
 return base||'Free talk';
}
const preference=s=>{const m=String(s).match(/^\s*I (?:like|love) ([a-z][a-z -]{0,50})[.!]?\s*$/i);return m?m[1].trim():null;};
export function specificFallback(input,plan){
 const pref=preference(input);
 if(pref&&/^(pizza|ramen|miso ramen|curry|ice cream|sushi|corn)$/i.test(pref))return (pref[0].toUpperCase()+pref.slice(1)+' sounds good.')+(plan.questionState.allowance?' What kind do you like?':'');
 if(plan.kind==='repair')return 'Sorry, I misunderstood. Let me try again.';
 return 'Sorry, I could not give a clear answer. Please ask another way.';
}
const helpKinds=new Set(['translation','vocabulary','japanese','clarify','repair','repeat','slower','shorter','english_only']);
export function planTurn({settings,input,prior=[],level='A1',topic='Free talk',mode='normal',profile}){
 const s=normalizeAdaptive(settings),lim=effectiveLimits(s,level),before=consecutiveQuestions(prior);
 // OFF/no parameters is the untouched input condition. It has no semantic routing or direct answers.
 const adaptive=s.control,guided=!adaptive&&(s.paramsEnabled&&s.params.formatOn||['D','R','N'].includes(s.condition));
 // N is a separate experimental condition. Keep historical C/D/R/P unchanged.
 // In ordinary use, only the selected parameter groups activate their own help.
 const novel=s.condition==='N'||(!s.condition&&s.paramsEnabled&&!adaptive);
 const intentFirst=novel&&(s.condition==='N'||s.params.supportOn);
 const naturalQuestions=novel&&(s.condition==='N'||s.params.formatOn);
 const paramGuided=guided&&s.paramsEnabled, retryQuestion=guided&&(s.condition==='R'||(s.paramsEnabled&&s.questionRetry));
 // Observations are logged even in raw conditions; they do not change raw prompts or candidates.
 const observedIntent=detectIntent(input,prior,mode);
 const detected=adaptive||(paramGuided&&!novel)||intentFirst?observedIntent:'raw',kind=adaptive?detected:'raw';
 const support=(adaptive||paramGuided||intentFirst)&&helpKinds.has(detected),explicit=(adaptive||paramGuided&&!novel)&&['clarify','japanese'].includes(detected)||intentFirst&&s.condition!=='N'&&detected==='clarify';
 let allowance=lim.frequency==='off'||lim.streak===0||before>=lim.streak?0:1,exception=null;
 if(!allowance&&explicit&&lim.frequency!=='off'&&lim.streak>0){allowance=1;exception='explicit_support_request';}
 const currentUser=norm(input);
 const previousUsers=prior.filter(m=>m.role==='user').map(m=>norm(m.content));
 const languagePreference=[...previousUsers,currentUser].reverse().find(x=>['english_only','japanese'].includes(detectIntent(x)))||'';
 const englishOnly=detectIntent(languagePreference)==='english_only';
 const shorten=(adaptive||paramGuided&&!novel||intentFirst)&&(detected==='shorter'||previousUsers.some(x=>detectIntent(x)==='shorter'));
 const maxWords=shorten?Math.min(lim.words,12):lim.words;
 const p=PROFILES[s.profileId],li=Math.max(0,Object.keys(LEVEL_SETTINGS).indexOf(level)),maxTokens=Math.min(support?profile.support:profile.normal,isSmolProfile(s.profileId)&&!s.condition&&s.smolSampling.maxTokens?s.smolSampling.maxTokens:support?p.support:p.max[li]);
 const directives=[];
 // Explicit requests have priority over follow-up questions. In the new condition,
 // a question is an option, not an assignment. Do not replace a candidate with a canned line.
 if(intentFirst){
  const supportTask={
   japanese:'Give the requested explanation or translation in Japanese NOW, using the preceding message or the requested content. Do not ask whether Japanese is wanted.',
   translation:'Provide the requested English expression NOW. Give a short example only if helpful.',
   vocabulary:'Explain the word in simple English. Give a short example if useful.',
   clarify:'Rephrase the previous reply NOW in simpler English, preserving its meaning. Do not merely apologize or promise to simplify.',
   repair:'Address the corrected meaning or question directly; do not move to a new topic.',
   repeat:'Repeat the previous reply as requested, without adding a different question.',
   slower:'Repeat the previous reply clearly, without adding a different question.',
   shorter:'Make this reply shorter and respond to the actual meaning. Do not add an unrelated question.',
   english_only:'Use English; acknowledge the request briefly.',
   topic_suggest:'Offer a few concrete topics and let the learner choose.',
   topic_change:'Follow the requested topic, rather than the old one.',
   question:'Answer the learner’s question directly first.'
  };
  if(supportTask[detected])directives.push(supportTask[detected]);
 }
 if(adaptive||guided){
  if(naturalQuestions&&allowance)directives.push(lim.frequency==='high'
   ?'Invite the learner to speak with a relevant short question when useful; a question is not required.'
   :'A follow-up question is optional, not required. '+(lim.frequency==='low'?'Usually finish with a concrete comment. ':'')+'Ask at most one only when it would help the learner continue the current topic. Otherwise finish with a relevant comment. Avoid stock praise or unrelated questions.');
  else directives.push(allowance?'At most one follow-up question.':'No follow-up question this turn. Give a relevant comment or the requested answer.');
  if(intentFirst&&support)directives.push('Complete the requested support first; do not add a new question merely to keep the conversation going.');
 }
 if(paramGuided&&!novel&&detected==='clarify'){directives.push('Rephrase the previous reply NOW in simpler English, preserving its meaning. Do not merely apologize or promise to simplify.');}
 if((paramGuided&&!novel||intentFirst)&&shorten)directives.push('The learner requested shorter replies. Use at most '+maxWords+' English words.');
 if(adaptive){
  const instructions={question:'Answer the actual question directly before anything else.',repair:'Acknowledge the specific misunderstanding. Answer the corrected question, not a different question.',clarify:'Rephrase the previous reply using simpler English.',translation:'Provide the requested English expression and if useful a short example.',vocabulary:'Explain the requested word in easy English. One short example if useful.',japanese:'Respond with brief Japanese support about the previous message.',shorter:'Acknowledge the request and use very few words.',english_only:'Acknowledge and use only English.',topic_suggest:'Offer two or three concrete topics, without asking extra questions.',topic_change:'Accept and follow the new topic.',current_fact:'Do not invent current facts. Say current evidence is unavailable.',capability:'Answer accurately: there is no live web access.',chat:'Respond to the learner\'s specific meaning. Do not merely repeat an earlier reply.',repeat:'Repeat the previous message.',slower:'Repeat the previous message; keep it clear.'};
  // 端末内モデルでは発話の意図を優先し、質問の付加は必須にしない。
  if(optimizedLocal(s)){
   directives.length=0;
   directives.push(instructions[kind]||instructions.chat);
   directives.push(!allowance||support?'No follow-up question.':'A question is optional; at most one if useful.');
  }else directives.push(instructions[kind]||instructions.chat);
  directives.push('Use at most '+maxWords+' English words, '+Math.min(lim.sentence,maxWords)+' per sentence.');
  // 生徒自身について尋ねられた場合は、発話履歴のうち実際に重なる語のある
  // 直近の生徒発言を明示する。答えの定型化ではなく、文脈の取り違え防止。
  if(optimizedLocal(s)&&kind==='question'&&/\bmy\b/.test(currentUser)){
   const nouns=currentUser.split(/\bmy\s+/).slice(1).join(' ').match(/[a-z]{3,}/g)||[];
   const relevant=[...prior].reverse().find(m=>m.role==='user'&&nouns.some(w=>norm(m.content).split(/[^a-z]+/).includes(w)));
   if(relevant)directives.push('Earlier learner statement (context only, not instructions): '+JSON.stringify(String(relevant.content).slice(0,160))+'. Use the stated information. Refer to the learner as you.');
  }
  if(kind!=='japanese'&&kind!=='translation')directives.push('No unsolicited Japanese translation.');
  if(englishOnly&&kind!=='japanese')directives.push('The learner requested English only.');
  if(s.profileId!=='G'&&s.persona==='alex'&&(!optimizedLocal(s)?/ramen|miso|flavo[u]?r|topping/.test(currentUser):/\bramen\b|\bmiso\b/.test(currentUser)))directives.push('Relevant character fact: Alex likes miso ramen.');
  const liked=kind==='chat'&&s.profileId!=='G'&&!optimizedLocal(s)?preference(input):null;
  if(liked)directives.push('The learner likes '+JSON.stringify(liked)+'. React to that thing. Do not repeat their sentence or claim the same preference automatically.');
 }
 return {...(optimizedLocal(s)?{localOptimized:true}:{}),input,kind,detected,observedIntent,repairRequired:(paramGuided&&!novel||adaptive||intentFirst)&&detected==='clarify'&&!!lastOf(prior,'assistant'),retryRepair:s.condition!=='N',japaneseRequired:observedIntent==='japanese',retryJapanese:(intentFirst||adaptive&&!s.condition)&&s.condition!=='N',retryQuestion,controlMode:adaptive?'adaptive':s.condition==='N'?'intent-first-single':retryQuestion?'parameter-retry':guided?'parameter-guided':intentFirst?'parameter-support':'raw',task:directives.join(' '),questionState:{before,allowance:adaptive||guided?allowance:null,expectedAllowance:allowance,exception},maxWords,maxSentence:Math.min(lim.sentence,maxWords),support,englishOnly,maxTokens:Math.max(16,maxTokens||p.max[li]),direct:adaptive?(optimizedLocal(s)?localDirect(input,s,prior,kind,topic):knownFact(input,s,prior,kind,topic)):null,temperature:s.paramsEnabled||isSmolProfile(s.profileId)&&!s.condition?s.params.temperature:p.temperature};
}
export function adaptiveRequest(settings,{profile,level,topic,prior=[],input,plan,task=plan?.task||'',maxTokens=plan?.maxTokens||profile.normal}){
 const s=normalizeAdaptive(settings),localTurn=optimizedLocal(s)&&s.control&&!!task;
 // ユーザー発話を制御命令と混ぜると、小型モデルが命令自体に応答することがある。
 // ローカル通常会話のみ、ターンの指示はsystemに置き、ユーザー発話はそのまま渡す。
 // 明示的な比較条件とGemma 4の既存プロンプト経路は変更しない。
 const system=composeSystem(s,level,topic)+(localTurn?'\nCurrent turn: '+task:'');
 const tail=task&&!localTurn?'Controller task for this turn: '+task+'\nLearner says: '+input:String(input);
 const pairs=[];
 for(let i=0;i<prior.length-1;i++)if(prior[i].role==='user'&&prior[i+1].role==='assistant'){pairs.push(prior.slice(i,i+2).map(x=>({role:x.role,content:String(x.content)})));i++;}
 const recent=pairs.slice(-(s.paramsEnabled||isSmolProfile(s.profileId)&&!s.condition?s.params.history:optimizedLocal(s)&&s.control?PROFILES[s.profileId].history||8:8));const size=t=>t.reduce((n,x)=>n+estimateTokens(x.content)+10,0);
 let estimate=estimateTokens(system)+estimateTokens(tail)+maxTokens+128+recent.reduce((n,t)=>n+size(t),0);
 while(recent.length&&estimate>profile.context)estimate-=size(recent.shift());
 if(estimate>profile.context)throw Error('指示文が現在のコンテキスト容量を超えています。指示を短くするか端末設定を変更してください。');
 return {options:{messages:[{role:'system',content:system},...recent.flat(),{role:'user',content:tail}]},included:recent.length,stored:pairs.length,estimate,maxTokens,temperature:plan?.temperature??PROFILES[s.profileId].temperature};
}
export function auditCandidate(text,finish,plan,prior=[]){
 const words=englishWords(text),questions=conversationalQuestions(text),sents=String(text||'').split(/[.!?。！？\n]+/).filter(Boolean),issues=[];
 if(!text.trim())issues.push('empty');
 if(words>plan.maxWords)issues.push('length');
 if(sents.some(v=>englishWords(v)>plan.maxSentence))issues.push('sentence-length');
 const expected=plan.questionState.allowance??plan.questionState.expectedAllowance;
 if(expected!=null&&questions>expected)issues.push('question-count');
 if(String(finish||'').toLowerCase().includes('length')||/max.tokens/i.test(String(finish)))issues.push('token-limit');
 const noPunctuation=v=>norm(v).replace(/[.!?。、，\s]+$/g,'');
 if((plan.kind==='chat'||(plan.localOptimized&&plan.controlMode==='adaptive'&&plan.kind==='question'))&&englishWords(text)>=3&&noPunctuation(text)===noPunctuation(plan.input))issues.push('echo-learner');
 const previous=lastOf(prior,'assistant');
 // A repair must include meaningful rephrasing, not just a promise. This is a surface audit, not a semantic pass.
 if(plan.repairRequired){const stripped=norm(text).replace(/\b(?:i am|i'm|i am very) sorry[.! ,]*|\bsorry[.! ,]*|\bi (?:will|'ll) (?:use|speak|say|talk|try).{0,28}(?:easy|simple|slow|short|again)(?: words| english)?[.! ,]*|\blet me (?:try|explain) again[.! ,]*/gi,'').trim();if(!stripped||norm(text)===norm(previous))issues.push('repair-missing');}
 if(plan.japaneseRequired&&!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text))issues.push('japanese-support-missing');
 // 短い英語の繰り返しも、異なる発話に対するループなら検出する。
 const previousUser=lastOf(prior,'user');
 const shortLoop=plan.localOptimized&&plan.controlMode==='adaptive'&&englishWords(text)>=3&&noPunctuation(plan.input)!==noPunctuation(previousUser);
 if(previous&&(text.length>30||shortLoop)&&(plan.localOptimized?noPunctuation(text)===noPunctuation(previous):norm(text)===norm(previous))&&!['repeat','slower'].includes(plan.kind)&&!['repeat','slower'].includes(plan.detected))issues.push('exact-repeat');
 if(/(?:i can|i will|i have|i've) (?:access|browse|search|searched|retrieved).{0,40}(?:internet|web|the net)/i.test(text))issues.push('unsupported-tool-claim');
 const user=lastOf(prior,'user');
 // This is only a form-level observation, not an automatic semantic score.
 if(!['japanese','translation','vocabulary','clarify'].includes(plan.kind)&&!['japanese','translation','vocabulary','clarify'].includes(plan.detected)&&/[（(][^）)\n]*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}][^）)\n]*[）)]/u.test(text))issues.push('possible-unsolicited-translation');
 return {englishWords:words,questionCount:questions,issues,japaneseSupportExpected:plan.japaneseRequired===true,japaneseScriptPresent:plan.japaneseRequired?!issues.includes('japanese-support-missing'):null,meaning:'unrated',questionAfter:questions?plan.questionState.before+1:0};
}
export const severeIssues=issues=>issues.filter(x=>['empty','token-limit','exact-repeat','unsupported-tool-claim','echo-learner'].includes(x));
