import {waitAbort,makePacer,recordKey,summarizeComparison,summarizeSequential} from './compare-tools.js?v=0.4.7r16';
import {SEARCH_SYSTEM,searchWeb,sourcePrompt} from './web-search.js?v=0.4.7r16';
import {createQuotaMeter,CAPS,QUOTA_KEY} from './quota.js?v=0.4.3r5';
import {cloudEngine,checkCloudStartup,probeMinimal} from './cloud-gemma.js?v=0.4.7r20sharedquota';
import {defaults as legacyDefaults,normalizeSettings as legacyNormalize,systemPrompt as legacySystemPrompt,researchRequest,LEVEL_SETTINGS} from './research-config.js?v=0.4.4r6';
import {defaultsForModel as researchDefaults,normalizeAdaptive as normalizeSettings,composeSystem as systemPrompt,profileFor,PROFILES,PROMPTS,planTurn,adaptiveRequest,auditCandidate,severeIssues,resolveActiveTopic,specificFallback,isSmolProfile,smolSamplingParams} from './adaptive-dialogue.js?v=0.4.7r21smol';
import {changeMemoryScope,observeMemory,finishMemory} from './conversation-memory.js?v=0.4.2';
import {selectedTheme} from './topic-continuity.js?v=0.4.2';
import {questionStreak,questionCount,englishWords} from './conversation.js?v=0.4.2';
import {newReview,beginReview,endReview,reviewData,recordCall,finishCall} from './review-export.js?v=0.4.7r16';
import {planReference,verifyReference,referenceEvidenceFallback} from './reference-dialogue.js?v=0.4.2';
import {FIXED_PROMPT,chooseContext} from './context-window.js?v=0.4.2';
import {newState,runTurn,classify} from './dialogue-engine.js?v=0.4.2';
import {resolveProfile,threadCount,loadConfig,benchmarkSummary} from './performance.js?v=0.4.2';
import {makePolicy,oldPolicy,enforceAnswer,inspectAnswer,speechSegments,comparisonCases,boundedHistory} from './conversation.js?v=0.4.2';
import {makeChunks,retrieve,evidencePrompt,inert,sourceRefs,clipBytes} from './rag-core.js?v=0.4.5r9';
import {initDiagnostics} from './diagnostics.js?v=0.4.7r16';
import {initSources,formatRefs} from './sources.js?v=0.4.5r9';
const CDN='https://cdn.jsdelivr.net/npm/@wllama/wllama@4.0.0/esm/';
const models={
 lite:{label:'Qwen2.5 Lite',size:400,name:'Qwen2.5-0.5B-Instruct-Q4_K_M.gguf',repo:'Qwen2.5-0.5B-Instruct-GGUF'},
 mini:{label:'SmolLM2 Mini',size:105,name:'SmolLM2-135M-Instruct-Q4_K_M.gguf',repo:'SmolLM2-135M-Instruct-GGUF'},
 lfm350:{label:'LFM2.5 350M',size:219,name:'LFM2.5-350M-QAD-Q4_0.gguf',repo:'LFM2.5-350M-GGUF',owner:'LiquidAI'},
 smol360:{label:'SmolLM2 360M',size:271,name:'SmolLM2-360M-Instruct-Q4_K_M.gguf',repo:'SmolLM2-360M-Instruct-GGUF'},
 gemma270:{label:'Gemma 3 270M（端末内）',size:292,name:'gemma-3-270m-it-Q8_0.gguf',repo:'gemma-3-270m-it-GGUF',owner:'ggml-org'},
 qwen35:{label:'Qwen3.5 0.8B',size:533,name:'Qwen3.5-0.8B-Q4_K_M.gguf',repo:'Qwen3.5-0.8B-GGUF',owner:'unsloth'},
 llama:{label:'Llama 3.2 1B',size:808,name:'Llama-3.2-1B-Instruct-Q4_K_M.gguf',repo:'Llama-3.2-1B-Instruct-GGUF'},
 standard:{label:'Qwen2.5 Standard',size:986,name:'Qwen2.5-1.5B-Instruct-Q4_K_M.gguf',repo:'Qwen2.5-1.5B-Instruct-GGUF'},
 gemma:{label:'Gemma 4 26B（Google）',size:0,name:'gemma-4-26b-a4b-it',cloud:true},
 gemma31:{label:'Gemma 4 31B（Google・予備）',size:0,name:'gemma-4-31b-it',cloud:true}
};
for(const m of Object.values(models))if(!m.cloud)m.url=`https://huggingface.co/${m.owner||'bartowski'}/${m.repo}/resolve/main/${m.name}`;
const $=id=>document.getElementById(id), selected=()=>document.querySelector('input[name=model]:checked').value;
let lib, manager, engine, ready=false, busy=false, current='', history=[], controller, lastAnswer='', recognition=null, preparing=false, tts=false, live=false, liveTimer=null, speechEpoch=0, micEpoch=0, micTimer=null, utterance=null, stopMicNow=null;
// モデル取得の中止は会話の停止と区別し、対応するAbortControllerだけを操作する。
let localDownload=null;
function updateDownloadControls(){
 const task=localDownload,active=!!task&&task.phase==='download';
 const button=$('cancelModelDownload'),row=$('modelDownloadControls');
 row.hidden=!active;button.hidden=!active;button.disabled=!active||task.controller.signal.aborted;
 button.textContent=active&&task.controller.signal.aborted?'キャンセル中…':'■ ダウンロードをキャンセル';
}
function cancelModelDownload(){
 const task=localDownload;if(!task||task.phase!=='download'||task.controller.signal.aborted)return;
 task.controller.abort();$('progress').hidden=true;
 setStatus('ダウンロードをキャンセルしています…');updateDownloadControls();
}
const setStatus=(t,error=false)=>{$('status').textContent=t;$('status').classList.toggle('error',error);if(error&&!ready)$('modelSelectionToggle').open=true;updateModelSummary();};
const selectedModel=()=>models[selected()];
const isCloud=key=>!!models[key]?.cloud;
const otherGemma=key=>key==='gemma31'?'gemma':'gemma31';
function updateWorkflowSummaries(){
 $('conditionsSummary').querySelector('.summary-marker-text').textContent=`② 会話内容・レベル・研究設定：${$('topic').value} / ${$('level').value}`;
 $('modeSummary').querySelector('.summary-marker-text').textContent=`③ 会話方法・音声：${$('chatMode').value==='voice'?'音声モード':'文字モード'}`;
}
for(const id of ['topic','level','chatMode'])$(id).addEventListener('change',updateWorkflowSummaries);
updateWorkflowSummaries();

// 起動完了時は表示位置・折りたたみ状態を変えず、モデル欄の状態表示だけを更新する。
function updateModelSummary(){
 const label=ready&&current?models[current].label:selectedModel()?.label||'モデル未選択';
 const pending=ready&&current!==selected()?` / 選択中：${selectedModel().label}`:'';
 $('modelSummary').querySelector('.summary-marker-text').textContent=`① モデル選択・起動：${label}（${busy&&!ready?'起動・処理中':ready?'起動済み':$('status').classList.contains('error')?'エラー・設定を開く':'未起動'}）${pending}`;
}
// 自分のAPIキーの利用分は端末内のセッションで別々に計測する。キー自体は保存しない。
let personalMeterSerial=0;
function createPersonalMeters(){
 const serial=++personalMeterSerial;
 return {gemma:createQuotaMeter(null,renderQuota,()=>Date.now(),QUOTA_KEY+'-personal-'+serial+'-26b'),gemma31:createQuotaMeter(null,renderQuota,()=>Date.now(),QUOTA_KEY+'-personal-'+serial+'-31b')};
}
let quotaMeters=createPersonalMeters();
const personalMeters=new Map();
const fmt=n=>n.toLocaleString('ja-JP');
// 試用枠のトークンはサーバーで全利用者分を集計する。端末側の個別カウンターは混ぜない。
function acceptTrialTokens(value,observedAt=Date.now()){
 const usage=value?.models??value;
 if(!usage||typeof usage!=='object')return;
 if(trialTokenUsage&&observedAt<trialTokenUsage.at)return;
 const clean={at:observedAt,received:Date.now(),models:{}};
 for(const model of [models.gemma.name,models.gemma31.name]){
  const q=usage[model];
  if(q&&Number.isSafeInteger(q.limit)&&q.limit>0&&Number.isSafeInteger(q.used)&&q.used>=0&&Number.isSafeInteger(q.remaining)&&q.remaining===Math.max(0,q.limit-q.used)&&Number.isSafeInteger(q.unknown)&&q.unknown>=0)clean.models[model]=q;
 }
 trialTokenUsage=clean;renderQuota();
}
function renderQuota(){
 const key=isCloud(current)?current:isCloud(selected())?selected():null;
 $('gemmaQuota').hidden=!(key&&(byokKey||trialMode()));if(!key)return;
 if(trialMode()){
  const q=trialTokenUsage&&Date.now()-trialTokenUsage.received<45000?trialTokenUsage.models[models[key].name]:null;
  $('quotaCaption').textContent='試用枠（全員） '+(key==='gemma31'?'31B':'26B');
  $('quotaRpm').textContent='本日使用 '+(trialRemaining===null?'—':180-trialRemaining)+' / 180 回';
  $('quotaNote').textContent='60秒上限 20回';
  $('quotaTokens').textContent='共有入力トークン残量 '+(q?(q.unknown?'≤':'')+fmt(q.remaining):'—')+' / '+fmt(q?.limit??CAPS.input);
  $('quotaTokens').title='試用版全利用者の選択モデル別・直近60秒のサーバー集計による推計。失敗・未応答など不明の試行があるときは≤で上限を表示。その他のGoogle利用分は含まない。';
  $('quotaRpd').textContent='API残量 '+(trialRemaining===null?'—':trialRemaining)+' / 180 回';
  $('quotaRpd').title=trialUpdated?'全利用者のサーバー集計（日本時間 '+trialUpdated+'）':'サーバー集計を確認中';
 }else{
  const q=quotaMeters[key].snapshot(),tokenText=q.unknown?'≤'+fmt(q.inputLeft):fmt(q.inputLeft);
  $('quotaCaption').textContent=models[key].label+'（自分のAPI）';
  $('quotaRpm').textContent='残り '+fmt(q.rpmLeft)+' / '+CAPS.rpm+' 回（分）';
  $('quotaNote').textContent='端末60秒推計';
  $('quotaTokens').textContent='入力トークン残量（推計） '+tokenText+' / '+fmt(CAPS.input);
  $('quotaTokens').title='このAPIキーでAlexがこのセッション中に計測した入力トークン（直近60秒）。別端末・他アプリのGoogle利用分は含まない。≤は未計測の試行があるときの上限値。';
  $('quotaRpd').textContent='API残量 '+fmt(q.rpdLeft)+' / '+fmt(CAPS.rpd)+' 回（日）';
  $('quotaRpd').title='このセッションの推計（Googleの利用枠実値ではない）。日次は米国太平洋時間0時に切替。';
 }
}

let activeConfig=null;
let dialogueState=newState(),research=researchDefaults(selected()),freeRecords=[],rawSinceControl=false,byokKey='',trialRemaining=null,trialUpdated='',trialChecking=false,trialTokenUsage=null;
const trialMode=()=>$('credentialMode').value==='trial';
const comparisonPacer=makePacer();let comparisonRunning=false,compareReport=null,compareJobs=[];
if(new URLSearchParams(location.search).get('trial')==='1')$('credentialMode').value='trial';
// 日次利用数は匿名のサーバー集計を取得。接続前も読める。AI推論は呼ばない。
async function refreshTrialStatus(){if(!trialMode()||trialChecking)return;trialChecking=true;const observedAt=Date.now();try{const r=await fetch('https://alex-api-route-probe.me-super2006.workers.dev/trial/health',{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(8000)});if(!r.ok)return;const v=await r.json();if(Number.isInteger(v.remaining)&&v.remaining>=0&&v.remaining<=180){trialRemaining=v.remaining;acceptTrialTokens(v.tokenUsage,observedAt);trialUpdated=new Date().toLocaleTimeString('ja-JP',{timeZone:'Asia/Tokyo',hour12:false});renderQuota();}return v;}catch{}finally{trialChecking=false;}}
const device=()=>({memory:navigator.deviceMemory,cores:navigator.hardwareConcurrency,isolated:globalThis.crossOriginIsolated,shared:typeof SharedArrayBuffer!=='undefined'});
const requestedProfile=()=>resolveProfile($('profile').value,device());
const sourceManager=initSources(()=>activeConfig?.profile||requestedProfile());
// Full visible transcript; model context history is deliberately much shorter.
let transcriptEntries=[], copyEpoch=0,reviewLog=newReview();

const paramIds={formatOn:'rpFormatOn',styleOn:'rpStyleOn',supportOn:'rpSupportOn',topicOn:'rpTopicOn',styleNote:'rpStyleNote',supportNote:'rpSupportNote',words:'rpWords',sentence:'rpSentence',questions:'rpQuestions',streak:'rpStreak',reaction:'rpReaction',disclosure:'rpDisclosure',humor:'rpHumor',association:'rpAssociation',correction:'rpCorrection',repair:'rpRepair',support:'rpSupport',topicPolicy:'rpTopic',reuse:'rpReuse',expressions:'rpExpressions',temperature:'rpTemperature',history:'rpHistory'};
const checkKeys=new Set(['formatOn','styleOn','supportOn','topicOn']);
// Each model has its own editable settings, including intentionally empty prompts.
const modelResearch=new Map([[research.modelKey,research]]);
function researchDraft(){const params={};for(const [k,id] of Object.entries(paramIds))params[k]=checkKeys.has(k)?$(id).checked:$(id).value;return normalizeSettings({active:true,control:$('researchControl').value==='on',persona:$('researchPersona').value,personaText:$('researchPersonaText').value,base:$('researchBase').value,extra:$('researchExtra').value,paramsEnabled:$('researchUseParams').checked,autoLimits:$('researchAutoLimits').checked,questionRetry:$('researchQuestionRetry').checked,params,revision:research.revision,modelKey:research.modelKey,...(isSmolProfile(research.profileId)?{smolSampling:{topP:$('smolTopP').value,topK:$('smolTopK').value,repeatPenalty:$('smolRepeat').value,maxTokens:$('smolMaxTokens').value}}:{})});}
function researchPreview(){const v=researchDraft();$('researchPrompt').value=systemPrompt(v,$('level').value,$('topic').value);$('researchPromptBox').hidden=false;}
function updateResearchUI(){
 $('personaField').hidden=$('researchPersona').value!=='custom';
 if($('researchAutoLimits').checked){const [w,z]=LEVEL_SETTINGS[$('level').value]||LEVEL_SETTINGS.A1;$('rpWords').value=String(w);$('rpSentence').max=String(Math.min(60,w));$('rpSentence').value=String(z);}
 const words=Number($('rpWords').value);$('rpSentence').max=String(Math.min(60,words));if(Number($('rpSentence').value)>words)$('rpSentence').value=String(words);
 for(const [id,suffix] of [['rpWords','語'],['rpSentence','語'],['rpStreak','ターン'],['rpTemperature','']])$(id+'Out').textContent=$(id).value+suffix;
 if(!$('researchPromptBox').hidden)researchPreview();
}
function showResearch(){const v=research;$('promptProfileBadge').textContent=(ready?'適用プロファイル：':'起動予定プロファイル：')+PROFILES[v.profileId].label+' / '+models[v.modelKey].label+(v.base===PROMPTS[v.profileId]?'（標準指示）':'（編集済み指示）');const free=$('ragMode').value==='free';$('experimentBadge').hidden=!v.active||!free;$('experimentBadge').textContent=v.control?'研究 JS ON':'研究 JS OFF';
 $('researchStatus').textContent=!free?'資料モード：独立した制御':`適用済み #${v.revision} / JS ${v.control?'ON':'OFF'} / 人格 ${{alex:'標準Alex',none:'なし',custom:'自由設定'}[v.persona]} / パラメーター ${v.paramsEnabled?'ON':'OFF'}。次の応答に自動反映。`+(v.control?'（モデル別支援制御）':v.paramsEnabled?(v.questionRetry?'（質問違反の再生成ON）':'（パラメーター指示）'):'（生応答・候補書換なし）');
}
function setResearchFields(v){$('researchControl').value=v.control?'on':'off';$('researchPersona').value=v.persona;$('researchPersonaText').value=v.personaText;$('researchBase').value=v.base;$('researchExtra').value=v.extra;$('researchUseParams').checked=v.paramsEnabled;$('researchAutoLimits').checked=v.autoLimits!==false;$('researchQuestionRetry').checked=v.questionRetry===true;for(const [k,id] of Object.entries(paramIds)){if(checkKeys.has(k))$(id).checked=v.params[k];else $(id).value=String(v.params[k]);}
 $('smolSampling').hidden=!isSmolProfile(v.profileId);
 if(v.smolSampling){$('smolTopP').value=String(v.smolSampling.topP);$('smolTopK').value=String(v.smolSampling.topK);$('smolRepeat').value=String(v.smolSampling.repeatPenalty);$('smolMaxTokens').value=String(v.smolSampling.maxTokens);}
 updateResearchUI();}
const researchFieldIds=['researchControl','researchPersona','researchPersonaText','researchBase','researchExtra','researchUseParams','researchAutoLimits','researchQuestionRetry','researchReset','smolTopP','smolTopK','smolRepeat','smolMaxTokens',...Object.values(paramIds)];
const blockedResearch=()=>busy||preparing||!!recognition||tts||live;
const personaKey=v=>v.persona==='custom'?'custom:'+v.personaText.trim():v.persona;
let contextPersona=personaKey(research);
function switchPersonaContext(next){
 const newKey=personaKey(next);if(contextPersona===newKey)return false;
 freeRecords=[];dialogueState=newState();rawSinceControl=false;lastAnswer='';contextPersona=newKey;return true;
}
function applyResearch(next){
 const changed=switchPersonaContext(next);
 research={...next,revision:research.revision+1};modelResearch.set(research.modelKey,research);showResearch();
 if(changed)$('researchStatus').textContent+=' 人格変更：AI入力履歴を更新。';
}
function syncResearchModel(key,activate=false){
 if(!models[key])return;
 if(research.modelKey!==key){
  modelResearch.set(research.modelKey,research);
  research=normalizeSettings(modelResearch.get(key)||researchDefaults(key),key);
  modelResearch.set(key,research);setResearchFields(research);
 }
 const changed=activate&&switchPersonaContext(research);showResearch();
 if(changed)$('researchStatus').textContent+=' 人格変更：AI入力履歴を新しくしました。';
}
for(const id of researchFieldIds.filter(x=>x!=='researchReset'))$(id).addEventListener('input',()=>{if(blockedResearch())return;if(['rpWords','rpSentence'].includes(id))$('researchAutoLimits').checked=false;updateResearchUI();applyResearch(researchDraft());});
$('level').addEventListener('change',()=>{updateResearchUI();if(!blockedResearch())applyResearch(researchDraft());});
$('researchReset').onclick=()=>{if(blockedResearch())return;const next=researchDefaults(research.modelKey);setResearchFields(next);applyResearch(next);controls();};
$('researchPreview').onclick=researchPreview;
$('researchReviewJump').onclick=()=>{const review=$('reviewBox').closest('details');$('diagnostics').open=true;review.open=true;review.scrollIntoView({block:'nearest'});if(reviewLog.records.length)previewReview();};
for(const id of ['level','topic'])$(id).addEventListener('change',()=>{if(!$('researchPromptBox').hidden)researchPreview();});
$('ragMode').addEventListener('change',showResearch);
setResearchFields(research);showResearch();

// 研究機能は研究版の中心なので常に利用できる。成人確認はAI実行・通信の条件に限る。
function showCloudControls(){
 const cloud=isCloud(selected());
 $('byokPanel').hidden=!cloud;$('localSetup').hidden=cloud;$('cloudSwitchNote').hidden=!cloud;
 for(const id of ['credentialMode','byokKey','cloudConnect','clearKey','cloudRoute','relayFallback','thinking','attempts','teacherAdult'])$(id).disabled=blockedResearch();
 const trial=trialMode();$('credentialLabel').textContent=trial?'招待コード':'自分のGoogle APIキー';$('byokLink').hidden=trial;$('trialNote').hidden=!trial;$('cloudAdvanced').hidden=trial;$('relayFallback').hidden=trial||$('relayFallback').hidden;
 $('keyStatus').textContent=$('byokKey').value.trim()?'キー入力済み。接続ボタンを押してください。':byokKey?'キー設定済（セッション内）':trial?'招待コードを入力して接続。':'APIキーを貼り付けて接続。';if(!blockedResearch())$('cloudConnect').textContent='クラウドAIを接続';
}
// タイトルのボタンは研究設定への移動だけを行い、表示・非表示の状態を持たない。
$('researchJump').onclick=()=>{$('conversationConditions').open=true;$('researchPanel').open=true;$('researchPanel').scrollIntoView({block:'start',behavior:'smooth'});};
$('teacherAdult').onchange=async()=>{
 if(!$('teacherAdult').checked){byokKey='';$('byokKey').value='';await dispose();resetChat();controls();setStatus('利用確認が未完了です。画面上の必須項目を確認してください。');return;}
 // 同意が完了した瞬間に、それ以前の警告を消して次の操作を案内する。
 controls();$('sendHint').textContent=ready?'':'利用確認済み。①でモデルを起動してください。';setStatus(isCloud(selected())?(trialMode()?'利用確認済み。招待コードを入力してください。':'利用確認済み。Google APIキーを入力し、接続してください。'):'利用確認済み。選択したモデルを起動してください。');
};
// キーの設定と接続は一つの操作。必須条件を満たさないときもボタンを無効化せず、理由を表示する。
function cloudInput(){
 const explain=(message,target)=>{setStatus(message,true);$('keyStatus').textContent=message;$(target).focus();return '';};
 if(!$('teacherAdult').checked)return explain('18歳以上・研究利用の確認欄にチェックしてください。','teacherAdult');
 const pending=$('byokKey').value.trim(),key=pending||byokKey;
 if(!key)return explain(trialMode()?'招待コードを入力してください。':'自分のGoogle APIキーを入力欄に貼り付けてください。','byokKey');
 if(trialMode()&&!/^AX-[a-f0-9]{32}$/.test(key))return explain('招待コードを確認してください。','byokKey');
 if(!trialMode()&&/^AX-[a-f0-9]{32}$/.test(key))return explain('招待コードは試用版を選択して入力してください。','byokKey');
 if(/\s/.test(key))return explain('APIキーに空白が含まれています。正しいキーを貼り付けてください。','byokKey');
 return key;
}
async function adoptCloudKey(key){
 if(key!==byokKey&&isCloud(current))await dispose();
 if(!trialMode()){
  // 同じ端末で別のAPIキーを使用しても利用量を混ぜない。保存しないハッシュで識別。
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
  const id=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  if(!personalMeters.has(id))personalMeters.set(id,createPersonalMeters());
  quotaMeters=personalMeters.get(id);
 }
 byokKey=key;$('byokKey').value='';
 $('keyStatus').textContent='キー設定済（セッション内）・接続を確認中…';
}
$('byokKey').addEventListener('input',()=>{if(!blockedResearch()){showCloudControls();if($('teacherAdult').checked&&$('byokKey').value.trim()&&$('status').textContent.includes('APIキーを入力欄に'))setStatus('キー入力済み。接続ボタンを押してください。');}});
$('byokKey').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();if(!blockedResearch())loadCloud();}});
// 接続種別の変更時には資格情報と既存接続を破棄する。別経路へ送らない。
$('credentialMode').onchange=async()=>{byokKey='';trialRemaining=null;trialUpdated='';trialTokenUsage=null;$('byokKey').value='';$('relayFallback').hidden=true;if(isCloud(current))await dispose();controls();refreshTrialStatus();setStatus(trialMode()?'招待コードを入力して接続。':'APIキーを入力して接続。');};
$('cloudConnect').onclick=()=>loadCloud();
$('relayFallback').onclick=()=>{$('cloudRoute').value='relay';loadCloud();};
$('clearKey').onclick=async()=>{byokKey='';$('byokKey').value='';if(isCloud(current))await dispose();controls();setStatus('APIキーを消去しました。');};
function makeCloud(key){return cloudEngine(()=>byokKey,trialMode()?null:quotaMeters[key],models[key].name,{thinking:()=>trialMode()?'MINIMAL':$('thinking').value,attempts:()=>trialMode()?3:$('attempts').value,route:()=>trialMode()?'trial':$('cloudRoute').value,adultConfirmed:()=>$('teacherAdult').checked,beforeSend:signal=>comparisonRunning&&trialMode()?comparisonPacer(signal):Promise.resolve(),onTrialRemaining:n=>{trialRemaining=n;trialUpdated=new Date().toLocaleTimeString('ja-JP',{timeZone:'Asia/Tokyo',hour12:false});renderQuota();},onTrialAttempt:()=>refreshTrialStatus(),onTrialUsage:value=>acceptTrialTokens(value),onRetry:(done,total,ms)=>setStatus(`Google APIが混雑（503）。${ms/1000}秒後に再試行（${done+1}/${total}）…`)});}
async function loadCloud(){
 const key=selected(),model=models[key];if(!isCloud(key))return;
 if(blockedResearch())return;const apiKey=cloudInput();if(!apiKey)return;
 busy=true;controller=new AbortController();controls();$('cloudConnect').textContent='接続確認中…';setStatus(model.label+'の接続を確認しています…');$('cloudBackup').hidden=true;$('cloudConversationError').hidden=true;$('relayFallback').hidden=true;
 try{await adoptCloudKey(apiKey);const engineNew=makeCloud(key);await checkCloudStartup(engineNew,controller.signal);
 const continuing=transcriptEntries.length>0;await dispose();engine=engineNew;current=key;ready=true;syncResearchModel(key,true);activeConfig={profile:{...requestedProfile(),context:16384,normal:224,support:192,pairs:25,history:12000},threads:null,requestedThreads:'—',backend:'google-api'};$('ragMode').value='free';$('ragMode').dispatchEvent(new Event('change'));$(key+'Cache').textContent='API応答確認済み';$('benchResult').textContent='クラウド設定で測定できます。';setStatus(model.label+' 起動完了 / Google API / 推論 '+$('thinking').value+(continuing?' / 会話履歴を保持':''));}
 catch(e){setStatus('クラウド接続エラー：'+e.message,true);$('cloudDiagnosisResult').textContent='通常接続：'+e.message;$(key+'Cache').textContent='接続失敗';if(!trialMode()&&e.code==='network_or_cors'&&$('cloudRoute').value==='direct')$('relayFallback').hidden=false;if(e.status===503||(!trialMode()&&e.status===429)){showCloudBackup(key,e.message);} }finally{controller=null;busy=false;controls();if($('status').classList.contains('error'))$('keyStatus').textContent=$('status').textContent;else if(ready&&isCloud(current))$('keyStatus').textContent='接続確認済み・キーはセッション内のみ';}
}

let backupKey='gemma31';
function showCloudBackup(key,message){
 backupKey=otherGemma(key);const label=models[backupKey].label;
 $('cloudBackup').hidden=false;$('cloudBackup').textContent=label+' に接続';
 $('cloudConversationErrorText').textContent=message;$('cloudConversationError').hidden=false;
 $('cloudConversationBackup').textContent=label+' に接続';
}
async function chooseBackup(){if(!byokKey||!$('teacherAdult').checked||blockedResearch())return;
 const radio=document.querySelector('input[name=model][value='+backupKey+']');radio.checked=true;
 $('modelSelectionToggle').open=true;controls();await loadCloud();
}
$('cloudBackup').onclick=chooseBackup;$('cloudConversationBackup').onclick=chooseBackup;
$('cloudDiagnosis').onclick=async()=>{
 const key=selected();if(!isCloud(key)||blockedResearch())return;const apiKey=cloudInput();if(!apiKey)return;busy=true;controller=new AbortController();controls();
 $('cloudDiagnosisResult').textContent='最小リクエスト送信中：'+models[key].label;
 try{await adoptCloudKey(apiKey);const result=await probeMinimal(makeCloud(key),controller.signal);$('cloudDiagnosisResult').textContent=`${models[key].label}：HTTP ${result.httpStatus} / ${result.elapsedMs}ms。最小リクエストに応答。通常接続も再試行してください。`;}
 catch(e){$('cloudDiagnosisResult').textContent='最小リクエスト：'+e.message;if(!trialMode()&&e.code==='network_or_cors'&&$('cloudRoute').value==='direct')$('relayFallback').hidden=false;}
 finally{controller=null;busy=false;controls();}
};

function setTheme(value){if(!['light','gray','dark'].includes(value))value='light';document.documentElement.dataset.theme=value;document.querySelectorAll('[data-theme-choice]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.themeChoice===value)));try{localStorage.setItem('alex-appearance-v1',value);}catch{}}
let theme='light';try{theme=localStorage.getItem('alex-appearance-v1')||'light';}catch{}setTheme(theme);document.querySelectorAll('[data-theme-choice]').forEach(b=>b.onclick=()=>setTheme(b.dataset.themeChoice));
// 折りたたみ見出しに付ける蛍光ペンの色だけを、端末内に記憶しておく。
// モデルや会話制御の設定とは独立させ、テーマ変更で選択色が失われないようにする。
const markerChoices=['pink','yellow','mint','blue','lavender','none'];
function setSummaryMarker(value){
 if(!markerChoices.includes(value))value='pink';
 document.documentElement.dataset.summaryMarker=value;
 $('summaryMarker').value=value;
 try{localStorage.setItem('alex-summary-marker-v1',value);}catch{}
}
let savedMarker='pink';
try{savedMarker=localStorage.getItem('alex-summary-marker-v1')||'pink';}catch{}
setSummaryMarker(savedMarker);
$('summaryMarker').addEventListener('change',e=>setSummaryMarker(e.target.value));

// Restore factual transcript memory when resuming controlled conversation, without generating replies.
function stateFromRecords(records){const next=newState();for(const row of records){if(next.topic!==row.topic||!next.selected){next.topic=row.topic;next.selected=row.topic;next.theme=selectedTheme(row.topic);changeMemoryScope(next.memory,row.topic);}
 const intent=classify(row.user,next.last,'normal').id;observeMemory(next.memory,row.user,intent,row.topic);
 finishMemory(next.memory,{input:row.user,original:row.user,intent,topic:row.topic,level:row.level},row.answer);next.turn++;next.last=row.answer;next.lastLevel=row.level;const q=row.answer.match(/[^.!?\n]*\?/g)?.at(-1)?.trim()||'';next.lastQuestion=q;if(q)next.asked=[...new Set([...next.asked,q])].slice(-48);}
 next.streak=questionStreak(records.flatMap(r=>[{role:'user',content:r.user},{role:'assistant',content:r.answer}]));return next;}
function restoreControlledState(){dialogueState=stateFromRecords(freeRecords);rawSinceControl=false;}
function freePrior(){return freeRecords.flatMap(r=>[{role:'user',content:r.user},{role:'assistant',content:r.answer}]);}
function commitFree(input,answer,level,topic,raw){freeRecords.push({user:input,answer,level,topic});freeRecords=freeRecords.slice(-25);if(raw)rawSinceControl=true;}

function reviewText(){return JSON.stringify(reviewData(reviewLog,transcriptEntries,{model:current?models[current].name:null,profile:activeConfig,mode:sourceManager.mode(),level:$('level').value,research:research}),null,2);}
function refreshReview(){const enabled=reviewLog.records.length>0;for(const id of ['reviewCopy','reviewSave','reviewPreview'])$(id).disabled=!enabled;$('reviewCount').textContent=`${reviewLog.records.length} ターン記録${reviewLog.dropped?'（古い詳細 '+reviewLog.dropped+' 件省略）':''}`;}
function previewReview(){const text=reviewText();$('reviewText').value=text;$('reviewBox').hidden=false;return text;}
$('reviewPreview').onclick=previewReview;$('reviewCopy').onclick=async()=>{const text=previewReview(),log=reviewLog;try{if(!navigator.clipboard?.writeText)throw Error('clipboard');await navigator.clipboard.writeText(text);if(log===reviewLog)$('reviewStatus').textContent='査読用JSONをコピーしました。';}catch{if(log!==reviewLog)return;$('reviewText').focus();$('reviewText').select();$('reviewStatus').textContent='自動コピーできない場合は選択されたJSONを手動でコピーしてください。';}};
$('reviewSave').onclick=()=>{const text=previewReview(),url=URL.createObjectURL(new Blob([text],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='alex-review-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);$('reviewStatus').textContent='JSONの保存を開始しました。';};
$('reviewClose').onclick=()=>{$('reviewBox').hidden=true;$('reviewText').value='';};
function updateCopy(){ $('copyChat').disabled=transcriptEntries.length===0; }
function clearCopy(){copyEpoch++;$('copyStatus').textContent='';$('copyFallback').hidden=true;$('copyText').value='';updateCopy();}
function localTimestamp(date){const pad=n=>String(n).padStart(2,'0');const time=`${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;return {time,full:`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${time}`,iso:date.toISOString()};}
function formatTranscript(){return transcriptEntries.map(({role,text,refs,timestamp,status})=>`${timestamp?'['+timestamp.full+'] ':''}${role==='user'?'You':'Alex'}${status==='failed'?' [応答なし]':''}: ${text}${refs?.length?'\n参照資料（LLM入力またはJS抽出根拠）:\n'+formatRefs(refs):''}`).join('\n\n');}
async function copyChat(){
 const text=formatTranscript();if(!text)return;
 const epoch=++copyEpoch;$('copyFallback').hidden=true;$('copyText').value='';$('copyStatus').textContent='';
 try{if(!navigator.clipboard?.writeText)throw Error('Clipboard API unavailable');await navigator.clipboard.writeText(text);if(epoch===copyEpoch)$('copyStatus').textContent='チャット全文をコピーしました。';}
 catch(e){if(epoch!==copyEpoch)return;$('copyText').value=text;$('copyFallback').hidden=false;$('copyStatus').textContent='自動コピーできませんでした。下の全文を手動でコピーしてください。';$('copyText').focus();$('copyText').select();}
}
$('copyChat').onclick=copyChat;$('closeCopy').onclick=clearCopy;
const voiceMode=()=>$('chatMode').value==='voice';
function updateRate(){const v=Number($('rate').value);$('rateValue').textContent=v.toFixed(2)+'×';$('rate').setAttribute('aria-valuetext',v.toFixed(2)+'倍');}
function controls(){
 updateDownloadControls();
 const audio=voiceMode();
 $('voicePanel').hidden=!audio;$('voiceSettings').hidden=!audio;$('rateControl').hidden=!audio;$('mic').hidden=!audio;
 $('chat').classList.toggle('text-mode',!audio);
 $('modeHint').textContent=audio?'音声入力・読み上げ・文字入力':'文字入力・文字応答';
 const locked=busy||preparing||!!recognition||tts||live;$('webSearch').disabled=locked;$('webProvider').disabled=locked;for(const id of researchFieldIds)$(id).disabled=locked;$('researchCompare').disabled=locked||!ready||!$('teacherAdult').checked;$('researchCompareResume').disabled=locked||!ready||!compareReport||compareReport.status==='complete'||compareReport.model!==models[current]?.name;$('researchRepeat').disabled=locked;$('researchConditions').disabled=locked;$('researchCases').disabled=locked;$('researchSuite').disabled=locked;
 $('llamaConsent').hidden=selected()!=='llama';$('acceptLlama').disabled=locked||(ready&&current==='llama');
 for(const id of ['cached','download','cacheDownload','check','local','remove','refreshStoredModels','unload','backend','threads','profile','file','reset','topic','level'])$(id).disabled=locked;
 document.querySelectorAll('input[name=model],button[data-cache-delete]').forEach(x=>x.disabled=locked);
 if(selected()==='llama'&&!$('acceptLlama').checked){for(const id of ['cached','download','cacheDownload','local'])$(id).disabled=true;}
 $('message').disabled=(audio&&busy)||preparing||!!recognition; $('ragMode').disabled=locked; $('sourceScope').disabled=locked;
 for(const id of ['send','start'])$(id).disabled=busy||preparing||!!recognition;
 $('mic').disabled=!audio||busy||preparing||!!recognition?.transcribing; $('mic').textContent=recognition?.transcribing?'文字起こし中…':recognition?'■ 話し終わった':'🎙 話す'+(tts?'（割り込み）':ready?'':'・認識テスト');
 $('stop').disabled=!controller&&!tts&&!recognition&&!preparing&&!live;
 $('live').disabled=!audio||(!live&&(!ready||busy||preparing||!!recognition||!voiceSupported()));
 $('live').textContent=live?'■ 連続音声会話を終了':'連続音声会話を開始';
 $('live').setAttribute('aria-pressed',String(live));
 for(const id of ['lang','allowCloud','installSpeech','checkSpeech','autoSend'])$(id).disabled=!audio||live||preparing||!!recognition;
 $('allowCloud').disabled=!audio||usesWhisper()||live||preparing||!!recognition; $('allowCloud').closest('label').hidden=usesWhisper(); $('installSpeech').disabled=!audio||busy||live||preparing||!!recognition||tts; $('voicePreview').disabled=!audio||busy||preparing||!!recognition||live||tts; $('voiceSelect').disabled=!audio||tts||busy||preparing||!!recognition||live;
 $('voicePreviewStop').disabled=!audio||!tts;$('ttsEngine').disabled=!audio||locked;$('releaseTTS').hidden=$('ttsEngine').value!=='kokoro';$('releaseTTS').disabled=locked||!kokoroReady;
 $('diagLongAuto').disabled=locked; $('diagThemeAuto').disabled=locked; $('diagReferenceAuto').disabled=locked;$('diagFeedbackAuto').disabled=locked; $('bench').disabled=!ready||locked; $('releaseSpeech').disabled=locked||!asrReady; updateProfile();
 if(ready)$('sendHint').textContent='';showCloudControls();updateModelSummary();renderQuota();const cloud=isCloud(selected());$('cloudDiagnosisPanel').hidden=!cloud;$('cloudDiagnosis').disabled=locked||!cloud;$('cloudBackup').disabled=locked||!byokKey;$('cloudConversationBackup').disabled=locked||!byokKey;if(!byokKey){$('cloudBackup').hidden=true;$('cloudConversationError').hidden=true;}$('cached').hidden=cloud;$('cached').textContent='保存済みモデルで開始';if(cloud){for(const id of ['download','cacheDownload','check','local','remove','file','backend','threads'])$(id).disabled=true;}if(isCloud(current))$('ragMode').disabled=true;if(!$('teacherAdult').checked){for(const id of ['cached','download','cacheDownload','local','check','mic','live'])$(id).disabled=true;}
 $('voiceMode').textContent=!audio?'文字モード':live?'連続会話：ON（交互通話）': '連続会話：OFF';
}
function updateProfile(){const p=requestedProfile(),d=device(),n=threadCount(p,$('threads').value,d);$('profileBadge').textContent='・'+p.label;$('profileInfo').textContent=`${p.label} / RAM ${Number.isFinite(d.memory)?'約'+d.memory+'GB（参考値）':'不明'} / ctx ${p.context} / batch ${p.batch} / ${n}スレッド / 生成上限 ${p.normal}/${p.support} tokens（B2/C1自由会話 ${p.key==='low'?'128/128':'160/192'}） / 資料 ${p.evidence}B${p.key==='low'&&['standard','llama'].includes(selected())?' / 4GB級端末ではMiniまたはLiteを先に検証してください。':''}`;$('activeProfile').textContent=activeConfig?`稼働中：${activeConfig.profile.label} / ctx ${activeConfig.profile.context} / batch ${activeConfig.profile.batch} / ${activeConfig.threads}スレッド${activeConfig.profile.key!==p.key||activeConfig.requestedThreads!==$('threads').value||activeConfig.backend!==$('backend').value?'（設定変更は次回起動時）':''}`:'稼働中の設定：なし';if(isCloud(current))$('activeProfile').textContent='稼働中：Google API / ctx 比較用 '+activeConfig.profile.context+' / ローカルCPUスレッド不使用';}
function env(){ $('env').textContent=`WebGPU: ${navigator.gpu?'認識あり':'なし'} / マルチスレッド条件: ${device().isolated&&device().shared?'あり':'なし（1スレッドで実行）'} / 論理CPU: ${navigator.hardwareConcurrency||'不明'}`; }
async function setup(){if(!isSecureContext)throw Error('HTTPSまたはlocalhostで開いてください。');if(!lib)lib=await import(CDN+'index.js');if(!manager)manager=new lib.ModelManager();}
// モデル選択と保存データの管理を分離します。旧版で取得したファイル、未完了の
// ファイルも列挙します。同じオリジンの別アプリのファイルを一括削除しません。
async function cachedFiles(){
 await setup();
 const entries=await manager.cacheManager.list(), valid=await manager.getModels(), known=new Map();
 for(const m of Object.values(models)){if(!m.cloud)known.set(await manager.cacheManager.getNameFromURL(m.url),m);}
 return entries.map(f=>{
  const m=known.get(f.name)||Object.values(models).find(m=>!m.cloud&&f.metadata?.originalURL===m.url);
  const url=f.metadata?.originalURL||m?.url||'';
  return {name:f.name,label:m?.label||f.name.replace(/^[a-f\d]{40,64}_/i,''),size:f.size,known:!!m,
   url,complete:valid.some(x=>x.url===url),modelName:m?.name||''};
 });
}
function renderSavedFiles(files){
 const box=$('storedModelsList');box.replaceChildren();if(!files.length){box.textContent='保存済みLLMはありません。';return;}
 const total=files.reduce((sum,f)=>sum+Math.max(0,f.size||0),0);
 const heading=document.createElement('p');heading.className='note';heading.textContent=files.length+'件 / 合計 約'+(total/1e6).toFixed(1)+' MB';box.append(heading);
 for(const f of files){
  const row=document.createElement('div');row.className='stored-model-row';
  const label=document.createElement('span');label.textContent=f.label+' / 約'+(f.size/1e6).toFixed(1)+' MB / '+(f.complete?'保存済み':'未完了または旧形式')+(f.known?'':'（その他の保存ファイル）');
  const button=document.createElement('button');button.type='button';button.className='quiet';button.textContent='削除';button.dataset.cacheDelete='true';button.setAttribute('aria-label',f.label+' を削除');
  button.onclick=()=>deleteStoredFile(f);row.append(label,button);box.append(row);
 }
}
async function refreshStoredFiles(){
 const files=await cachedFiles();renderSavedFiles(files);
 for(const [key,m] of Object.entries(models)){if(m.cloud)continue;const found=files.find(f=>f.url===m.url);
  $(key+'Cache').textContent='保存状況：'+(found?(found.complete?'保存済み':'未完了'):'未保存');}
 return files;
}
async function lookup(){await setup();const list=await manager.getModels();await refreshStoredFiles();return list;}
async function deleteStoredFile(f){
 if(busy||preparing||recognition||tts||live)return;
 if(!confirm(f.label+'（約'+(f.size/1e6).toFixed(1)+' MB）をブラウザから削除しますか？'+(f.known?'':'\n他のアプリの保存ファイルでないことをご確認ください。')))return;
 busy=true;controls();try{
  // 使用中のファイルだけ、モデルを停止してから削除します。
  if(ready&&!isCloud(current)&&(f.url===models[current]?.url||!f.known))await dispose();
  await manager.cacheManager.delete(f.name);
  const remaining=await refreshStoredFiles();if(remaining.some(x=>x.name===f.name))throw Error('ファイルが残っています。別のタブを閉じて再試行してください。');
  $('storedModelsStatus').textContent=f.label+' を削除しました。';setStatus('保存データを削除しました。');
 }catch(e){$('storedModelsStatus').textContent='削除できません：'+e.message;}
 finally{busy=false;controls();}
}
async function dispose(){ready=false;current='';activeConfig=null;$('benchResult').textContent='モデル起動後に測定できます。';if(engine){const old=engine;engine=null;await old.exit();}}
function resetChat(){dialogueState=newState();contextPersona=personaKey(research);freeRecords=[];rawSinceControl=false;reviewLog=newReview();$('reviewBox').hidden=true;$('reviewText').value='';$('reviewStatus').textContent='';refreshReview();$('dialogueTrace').textContent='まだ会話がありません。';sourceManager.reset();history=[];transcriptEntries=[];clearCopy();lastAnswer='';$('chat').replaceChildren();$('metrics').textContent='生成時間・トークン数：—';stopTTS();}
function progress({loaded,total}){const el=$('progress');el.hidden=false;if(total>0){el.value=Math.min(100,100*loaded/total);setStatus(`取得中 ${Math.round(loaded/1e6)} / ${Math.round(total/1e6)} MB (${Math.floor(el.value)}%)`);}else{el.removeAttribute('value');setStatus(`取得中 ${Math.round(loaded/1e6)} MB`);}}
async function load(kind){if(busy)return;const key=selected(),m=models[key];if(m.cloud)return loadCloud();if(!$('teacherAdult').checked)return;const file=$('file').files[0];
 if(key==='llama'&&!$('acceptLlama').checked){setStatus('Llamaの利用条件への同意が必要です。',true);return;}
 if(kind==='local'&&(!file||!file.name.toLowerCase().endsWith('.gguf'))){setStatus(`選択中の${m.label}には対応するGGUFファイルを指定してください。`,true);return;}
 if((kind==='download'||kind==='cacheDownload')&&!confirm(`${m.label} の未保存モデルは約${m.size}MB通信します。学校の一斉ダウンロードは避けてください。開始しますか？`))return;
 busy=true;controller=new AbortController();const signal=controller.signal;
 const downloading=kind==='download'||kind==='cacheDownload';
 // ダウンロードの段階でだけキャンセルを表示。取得済みファイルの起動処理とは分ける。
 localDownload=downloading?{controller,phase:'download'}:null;
 $('progress').hidden=true;controls();setStatus('推論エンジンを準備中…');
 const abortIfStopped=()=>{if(signal.aborted)throw new DOMException('Stopped','AbortError');};
 const guardedProgress=info=>{if(!signal.aborted)progress(info);};
 let next;try{await setup();abortIfStopped();let source;
 if(kind==='local'){source=[file];}
 else if(kind==='download'){
  // OPFSが失敗する環境でも開始できるよう、直接取得で一時Fileを作成する。
  const resp=await fetch(m.url,{credentials:'omit',signal});if(!resp.ok)throw Error('モデル取得 HTTP '+resp.status);
  if(!resp.body)throw Error('モデルの取得データがありません。');
  const reader=resp.body.getReader(),chunks=[];let loaded=0;const total=Number(resp.headers.get('Content-Length'))||0;
  try{
   for(;;){abortIfStopped();const {done,value}=await reader.read();abortIfStopped();if(done)break;chunks.push(value);loaded+=value.byteLength;guardedProgress({loaded,total});}
   source=[new File(chunks,m.name,{type:'application/octet-stream'})];
  }finally{
   // Fetch自体はsignalで止まる。中止時のReaderも解放し、未完成Fileを起動しない。
   if(signal.aborted)try{await reader.cancel();}catch{}
   reader.releaseLock();
  }
 }else{const list=await lookup();abortIfStopped();source=list.find(x=>x.url===m.url);if(!source&&kind==='cached')throw Error('保存済みモデルがありません。「取得して開始」または手元のGGUFを選択してください。');if(!source)source=await manager.downloadModel(m.url,{progressCallback:guardedProgress,signal});}
 abortIfStopped();if(localDownload){localDownload.phase='loading';$('progress').hidden=true;updateDownloadControls();}
 await dispose();abortIfStopped();setStatus('モデルをメモリへ読み込み中…');
 next=new lib.Wllama({default:CDN+'wasm/wllama.wasm'},{modelManager:manager,allowOffline:true});
 const gpu=$('backend').value==='gpu';if(gpu&&!navigator.gpu)throw Error('WebGPU非対応です。CPUを選択してください。');
 const profile=requestedProfile(),threads=threadCount(profile,$('threads').value,device());
 // Qwen3.5 0.8B は思考なしの会話用。モデル既定テンプレートの thinking 引数も明示します。
 const config=loadConfig(profile,threads,gpu);
 if(key==='qwen35')Object.assign(config,{reasoning:false,default_template_kwargs:{enable_thinking:false}});
 await next.loadModel(source,config);if(signal.aborted)throw new DOMException('Stopped','AbortError');engine=next;next=null;ready=true;current=key;syncResearchModel(key,true);activeConfig={profile,threads:engine.getNumThreads(),requestedThreads:$('threads').value,backend:$('backend').value};$('benchResult').textContent='このモデル・設定で測定できます。';setStatus(`${m.label} 起動完了 / ${gpu?'WebGPU（指定）':'CPU指定'} / ${engine.getNumThreads()}スレッド`);$('cloudBackup').hidden=true;$('cloudConversationError').hidden=true;try{await lookup();}catch(e){console.warn(e);}
 }catch(e){if(!signal.aborted)console.error(e);if(next)try{await next.exit();}catch{}const cancelledDownload=signal.aborted&&localDownload?.phase==='download';setStatus(cancelledDownload?'ダウンロードをキャンセルしました。別のモデルを選べます。':signal.aborted?'起動を停止しました。':'起動エラー：'+(e.message||e),!signal.aborted);
 }finally{localDownload=null;controller=null;busy=false;$('progress').hidden=true;controls();}}
function bubble(role,text,refs=[]){const timestamp=localTimestamp(new Date());transcriptEntries.push({role,text,refs,timestamp});updateCopy();const box=document.createElement('article');box.className='bubble '+role;const who=document.createElement('div');who.className='who';who.textContent=role==='user'?'You':'Alex';const clock=document.createElement('time');clock.className='chat-timestamp';clock.dateTime=timestamp.iso;clock.textContent=timestamp.time;clock.title=timestamp.full;clock.setAttribute('aria-label',timestamp.full);who.append(' ',clock);const content=document.createElement('div');content.className='content';content.textContent=text;box.append(who,content);if(role==='assistant'){const b=document.createElement('button');b.type='button';b.textContent='▶ もう一度';b.onclick=()=>{if(!voiceMode()||busy||recognition||preparing)return;clearLiveTimer();speak(text);};box.append(b);if(refs.some(r=>r.kind==='web')){const d=document.createElement('details');d.className='answer-sources';d.open=true;const summary=document.createElement('summary');const markerText=document.createElement('span');markerText.className='summary-marker-text';markerText.textContent='検索で取得した参照元';summary.append(markerText);d.append(summary);for(const r of refs){const row=document.createElement('div'),a=document.createElement('a');a.href=r.url;a.textContent='['+r.label+'] '+r.title;a.target='_blank';a.rel='noopener noreferrer';row.append(a);if(r.license){const c=document.createElement('a');c.href='https://creativecommons.org/licenses/by-sa/4.0/';c.target='_blank';c.rel='noopener noreferrer';c.textContent=' ／ Wikipedia contributors ／ '+r.license;row.append(c);}d.append(row);}box.append(d);}else sourceManager.appendRefs(box,refs);}$('chat').querySelector('.empty')?.remove();$('chat').append(box);$('chat').scrollTop=$('chat').scrollHeight;return box;}
function chatOptions(key,instruction,prior,text){
 // All four selected Instruct GGUFs use their embedded chat templates (jinja:true).
 const turns=[...prior.map(x=>({...x})),{role:'user',content:text}];
 return {messages:[{role:'system',content:instruction},...turns]};
}
function visibleAnswer(raw,key){
 if(typeof raw!=='string')return '';
 // Defensive filtering, regardless of model. Do not present truncated reasoning markup.
 if(/<think>/i.test(raw)&&!/<\/think>/i.test(raw))return '';
 return raw.replace(/<think>[\s\S]*?<\/think>/gi,'').trim();
}
// Shared adapter used by both the actual chat and the real-model diagnostic.
// Dedicated reference adapter: no free-talk question frame in Q&A. The reference history belongs to its source scope.
async function runReference(input,ctx,state,level,signal,reviewCalls=[]){
 const profile=activeConfig?.profile||requestedProfile(),trace={intent:ctx.activity?.kind||ctx.policy,frame:'Reference / '+ctx.route,topic:ctx.topic||ctx.focus||'資料',theme:{label:ctx.focus||ctx.topic||'資料',turns:ctx.turns||0,reason:'reference'},limit:ctx.activity?.limit||ctx.limit||220,calls:0,attempts:[],fallback:false,slotSource:'none',question:'',questionType:'none',branch:'',prompt:ctx.instruction||'',inference:[]};
 if(signal?.aborted)throw new DOMException('Stopped','AbortError');
 if(ctx.activity)return {text:ctx.activity.text,state,trace,tokens:0};
 const t=performance.now();
 // Preserve actual prior speaker turns, limited to budget. For a low profile use at most 4 pairs, subject to the byte budget.
 const prior=ctx.prior||[];const count=Math.min(profile.key==='low'?4:8,prior.length);const clip=(v,n)=>clipBytes(v,n)+(new TextEncoder().encode(v).length>n?' [excerpt]':'');let recent=prior.slice(-count).flatMap(x=>[{role:'user',content:clip(x.user,profile.key==='low'?120:240)},{role:'assistant',content:clip(x.alex,profile.key==='low'?220:480)}]);
 recent=boundedHistory(recent,profile.key==='low'?520:profile.key==='high'?3000:2400);
 const options=chatOptions(current,ctx.instruction,recent,ctx.text);let res;trace.calls=1;const params={max_tokens:Math.min(profile.normal,ctx.policy==='qa'?100:128),temperature:0.2,top_p:0.9,cache_prompt:true,stream:false};const call=recordCall(reviewCalls,options,params);
 try{res=await engine.createChatCompletion({...options,...params,abortSignal:signal});}catch(e){call.status='error';call.error=String(e.message||e);if(signal?.aborted||!/context|kv.cache.full|too many tokens|prompt.*(?:long|large)/i.test(String(e.message||e)+' '+String(e.type||'')))throw e;trace.attempts.push({raw:'',issues:['context-limit']});trace.fallback=true;return {text:ctx.fallback,state,trace,tokens:0};}
 if(signal?.aborted){call.status='aborted';throw new DOMException('Stopped','AbortError');}trace.calls=1;
 trace.referenceInput=(ctx.hits||[]).map(h=>({title:h.source.title,index:h.chunk.index}));
 const raw=visibleAnswer(res.choices?.[0]?.message?.content,current);finishCall(call,res,raw,(performance.now()-t)/1000);const checked=referenceEvidenceFallback(verifyReference(raw,ctx),ctx);
 trace.attempts.push({raw,issues:checked.issues});trace.fallback=!checked.accepted;trace.semantic=checked.guard||null;trace.slotSource=checked.accepted?'model':'reference-fallback';trace.inference.push({included:Math.floor(recent.length/2),stored:ctx.turns||0,promptTokens:res.usage?.prompt_tokens??null,cachedTokens:res.usage?.prompt_tokens_details?.cached_tokens??res.timings?.cache_n??null,completionTokens:res.usage?.completion_tokens??null,seconds:(performance.now()-t)/1000,cacheRequested:true});
 if(ctx.policy==='qa'&&checked.hits){ctx.hits=checked.hits;ctx.refs=sourceRefs(ctx.hits);}
 return {text:checked.text,state,trace,tokens:res.usage?.completion_tokens??null};
}

async function runLegacyRaw(input,state,level,topic,prior,signal,calls,settings){
 const profile=activeConfig?.profile||requestedProfile();
 // For custom/unspecified personas, retain only persona-independent JS turn planning.
 // JS OFF sends the learner input unchanged; JS ON adds current turn-length/question guidance.
 const generic=settings.control;
 const p=settings.params,custom=settings.paramsEnabled&&p.formatOn;
 const [defaultWords,defaultSentence]=LEVEL_SETTINGS[level]||LEVEL_SETTINGS.A1;
 const words=custom?p.words:defaultWords,sentence=custom?p.sentence:defaultSentence;
 const streak=custom?p.streak:2,questionLimit=custom&&p.questions==='off'||streak===0||questionStreak(prior)>=streak?0:1;
 const task=generic?`Respond to the actual learner intent. Aim for ${words} English words total, ${sentence} per sentence. ${questionLimit?'At most one follow-up question.':'No follow-up question this turn; use a statement or give the requested support.'} Do not introduce any character facts beyond the current system persona.`:'';
 const q=researchRequest(settings,{profile,level,topic,prior,input,task,maxTokens:settings.fixedMax||Math.min(128,profile.normal)});
 const params={max_tokens:q.maxTokens,temperature:q.temperature,top_p:0.9,cache_prompt:true,stream:false,...(current==='qwen35'?{chat_template_kwargs:{enable_thinking:false}}:current==='lfm350'?{top_k:50,repeat_penalty:1.05}:{})};
 const t=performance.now(),call=recordCall(calls,q.options,params);
 let res;try{res=await engine.createChatCompletion({...q.options,...params,abortSignal:signal});}catch(e){call.status='error';call.error=String(e.message||e);throw e;}
 if(signal?.aborted){call.status='aborted';throw new DOMException('Stopped','AbortError');}
 const candidate=visibleAnswer(res.choices?.[0]?.message?.content,current),seconds=(performance.now()-t)/1000;finishCall(call,res,candidate,seconds);
 if(!candidate)throw Error('LLMの可視応答が空でした。研究OFFモードでは代替応答に置き換えません。');
 const usage=res.usage||{};const issues=generic?[...(englishWords(candidate)>words?['length']:[]),...(questionCount(candidate)>questionLimit?['question-count']:[])]:[];return {text:candidate,state,tokens:usage.completion_tokens??null,trace:{researchMode:generic?'persona-neutral-controlled':'raw',researchRevision:settings.revision,intent:generic?'persona-neutral':'raw',frame:generic?'研究: JS ON / 人格非依存の一般制御':'研究: JS OFF / LLM直接応答',topic,theme:{label:'制御なし',turns:0,reason:'raw'},level,limit:generic?`${words}語・質問${questionLimit}件（監査のみ）`:'LLM指示のみ',calls:1,attempts:[{raw:candidate,issues,accepted:true}],fallback:false,slotSource:'raw-model',question:'',questionType:'none',branch:'',prompt:q.options.messages[0].content,memory:{retained:q.stored,known:[]},inference:[{included:q.included,stored:q.stored,estimate:q.estimate,promptTokens:usage.prompt_tokens??null,cachedTokens:usage.prompt_tokens_details?.cached_tokens??res.timings?.cache_n??null,completionTokens:usage.completion_tokens??null,seconds,cacheRequested:true}]}};
}

// Model-aware runner: turn planning, real model calls and audits are deliberately separate.
// No response is silently replaced in the raw or parameter-guided research conditions.
async function runAdaptive(input,state,mode,level,topic,prior,signal,calls,settings){
 const profile=activeConfig?.profile||requestedProfile(),selectedTopic=topic;
 if(settings.control)topic=resolveActiveTopic(selectedTopic,state,input);
 const plan=planTurn({settings,input,prior,level,topic,mode,profile});
 if(settings.fixedMax)plan.maxTokens=Math.min(settings.fixedMax,profile.normal);if(Number.isFinite(settings.fixedTemperature))plan.temperature=settings.fixedTemperature;
 const started=performance.now(),attempts=[],inference=[];
 let answer='',source='raw-model',fallback=false,tokenSum=0,tokenKnown=true,actualPrompt=systemPrompt(settings,level,topic),finalAudit=null;
 const generate=async(task,forceRetry=false)=>{
  const q=adaptiveRequest(settings,{profile,level,topic,prior,input,plan,task});
  actualPrompt=q.options.messages[0].content;
  const params={max_tokens:q.maxTokens,temperature:forceRetry?Math.min(.2,q.temperature):q.temperature,top_p:.9,cache_prompt:true,stream:false,
    ...(current==='qwen35'?{chat_template_kwargs:{enable_thinking:false}}:current==='lfm350'?{top_k:50,repeat_penalty:1.05}:{}),...smolSamplingParams(settings)};
  const t=performance.now(),call=recordCall(calls,q.options,params);
  let res;try{res=await engine.createChatCompletion({...q.options,...params,abortSignal:signal});}catch(e){call.status='error';call.error=String(e.message||e);throw e;}
  if(signal?.aborted){call.status='aborted';throw new DOMException('Stopped','AbortError');}
  const candidate=visibleAnswer(res.choices?.[0]?.message?.content,current),seconds=(performance.now()-t)/1000,usage=res.usage||{};
  finishCall(call,res,candidate,seconds);
  const audit=auditCandidate(candidate,res.choices?.[0]?.finish_reason,plan,prior);
  attempts.push({raw:candidate,issues:audit.issues,accepted:false,audit});
  inference.push({included:q.included,stored:q.stored,estimate:q.estimate,promptTokens:usage.prompt_tokens??null,cachedTokens:usage.prompt_tokens_details?.cached_tokens??res.timings?.cache_n??null,completionTokens:usage.completion_tokens??null,seconds,cacheRequested:true});
  if(typeof usage.completion_tokens==='number')tokenSum+=usage.completion_tokens;else tokenKnown=false;
  return {candidate,audit};
 };
 if(plan.direct){
  answer=plan.direct.text;source=plan.direct.source;finalAudit=auditCandidate(answer,null,plan,prior);
 }else{
  let first=await generate(plan.task);
  let best=first,bestIdx=0;
  const violations=a=>[...(settings.control?severeIssues(a.issues):[]),...(plan.retryQuestion&&a.issues.includes('question-count')?['question-count']:[]),...(plan.repairRequired&&plan.retryRepair&&a.issues.includes('repair-missing')?['repair-missing']:[]),...(plan.retryJapanese&&a.issues.includes('japanese-support-missing')?['japanese-support-missing']:[])];
  const initialViolations=violations(first.audit);
  if(initialViolations.length){
   const retryTask=(plan.task+(initialViolations.includes('question-count')?' Previous candidate exceeded the question allowance. '+(plan.questionState.allowance===0?'Do not ask any question.':'Ask at most one question.')+' Answer the learner directly.':'')+(initialViolations.includes('repair-missing')?' Give a concrete, simpler rephrasing of the previous reply. Do not only apologize.':'')+(initialViolations.includes('japanese-support-missing')?' The previous candidate did not provide Japanese. Provide the requested Japanese explanation now. Do not ask permission.':'')+(settings.control?' Make the reply short, complete and relevant. Do not repeat or claim to search.':'')+(plan.localOptimized&&initialViolations.includes('exact-repeat')?' The last reply is a repetition. Answer the current message in a new sentence.':'')+(plan.localOptimized&&initialViolations.includes('echo-learner')?' Answer the learner instead of copying the last message.':'')).trim();
   try{const second=await generate(retryTask,true);if(second.candidate&&violations(second.audit).length<initialViolations.length&&!severeIssues(second.audit.issues).length){best=second;bestIdx=1;}}
   catch(e){if(signal?.aborted||!first.candidate)throw e;inference.push({retryError:String(e.message||e),httpStatus:e.status??null});}
  }
  if(!best.candidate&&!settings.control)throw Error('LLMの可視応答が空でした。JS OFFでは代替応答に置き換えません。');
  if(settings.control&&(!best.candidate||severeIssues(best.audit.issues).length)){
   answer=best.audit.issues.includes('unsupported-tool-claim')?"I can't browse the web in this chat.":specificFallback(input,plan);
   source='support_fallback';fallback=true;finalAudit=auditCandidate(answer,null,plan,prior);
  }else{answer=best.candidate;attempts[bestIdx].accepted=true;source=settings.control?'model':'raw-model';finalAudit=best.audit;}
 }
 if(signal?.aborted)throw new DOMException('Stopped','AbortError');
 const actualHistory=inference.filter(x=>Number.isInteger(x.included)).at(-1);
 return {text:answer,state:{...state,selected:selectedTopic,topic,last:answer,turn:(state.turn||0)+1},tokens:tokenKnown?tokenSum:null,trace:{
  researchMode:plan.controlMode,researchRevision:settings.revision,promptProfile:settings.profileId+(isCloud(current)?'-v5':isSmolProfile(settings.profileId)?'-v7':'-v6'),intent:plan.kind,
  detectedIntent:plan.detected,observedIntent:plan.observedIntent,intentSource:settings.control?'js-rule':plan.detected!=='raw'?'parameter-guidance':'raw',frame:'研究: '+plan.controlMode,topic,theme:{label:plan.controlMode,turns:0,reason:'model-profile'},level,
  limit:plan.maxWords+'語 / '+plan.maxSentence+'語/文',calls:calls.length,attempts,fallback,slotSource:source,question:'',questionType:'none',branch:'',
  prompt:calls.length?actualPrompt:'LLM呼び出しなし／'+source,task:plan.task,memory:{retained:actualHistory?.stored??Math.floor(prior.length/2),known:[],included:actualHistory?.included??0},
  questionState:{...plan.questionState,after:finalAudit.questionAfter},outputAudit:finalAudit,retrieval:{executed:false,sourceRefs:[]},inference,seconds:(performance.now()-started)/1000
 }};
}
async function runDialogue(input,mode,ctx,state,level,topic,prior,last,signal,reviewCalls=[],researchSettings=null){
 if(ctx?.policy||ctx?.activity)return runReference(input,ctx,state,level,signal,reviewCalls);
 if(researchSettings?.active&&!ctx){if(!researchSettings.legacy)return runAdaptive(input,state,mode,level,topic,prior,signal,reviewCalls,researchSettings);if(!researchSettings.control||researchSettings.persona!=='alex')return runLegacyRaw(input,state,level,topic,prior,signal,reviewCalls,researchSettings);}
 const profile=activeConfig?.profile||requestedProfile();let tokens=0,tokenKnown=true;const inference=[];
 const result=await runTurn(state,{input,mode,level,topic,rag:ctx?.mode||'',referenceRoute:ctx?.route||'',referenceActivity:ctx?.activity||null,referencePractice:ctx?.practice||false,referenceFallback:ctx?.fallback?.text||'',last,prior,modelTier:current==='mini'?'mini':'default'},async (plan,attempt)=>{
  const previous=ctx&&ctx.previousReply&&(ctx.continued||mode==='help')&&mode!=='start'?'\nPrevious reply (context only, not evidence): '+inert(ctx.previousReply.slice(0,profile.previous)):'';
  const user=ctx?String(ctx.text||'')+previous:(mode==='help'||plan.intent==='help')&&last?`Previous Alex reply: ${inert(last.slice(0,profile.previous))}\nLearner: ${input}`:plan.input;
  const max=Math.min(researchSettings?.fixedMax||Infinity,plan.tokens,plan.advanced?(profile.key==='low'?128:192):plan.support?profile.support:(['B2','C1'].includes(plan.level)?(profile.key==='low'?128:224):profile.normal));
  // Reference modes and language help keep their dedicated prompt and never consume free-chat history.
  const free=!ctx&&!plan.rag&&!plan.support&&mode==='normal';
  let windowInfo=null,options,researchWindow=null;
  if(researchSettings?.active&&!ctx){researchWindow=researchRequest(researchSettings,{profile,level,topic,prior,input:user,task:plan.instruction,maxTokens:max});options=researchWindow.options;windowInfo=researchWindow;}else if(free&&plan.mini&&!plan.advanced){const turns=plan.state.memory.turns.slice(-2);const recent=turns.flatMap(t=>[{role:'user',content:t.user},{role:'assistant',content:t.alex}]);windowInfo={included:turns.length,stored:plan.state.memory.turns.length,estimate:null};options=chatOptions(current,'You are Alex, a Canadian friend. You speak a little Japanese. Use easy English. Reply only as Alex.',recent,plan.instruction+'\nLearner: '+user);}else if(free){const tail=`Current task (not part of history):\n${plan.instruction}\nLearner says: ${user}`;windowInfo=chooseContext(plan.state.memory.turns.slice(-8),plan.instruction,user,{context:profile.context,maxTokens:max,floor:plan.state.memory.promptFloor||0});
   if(windowInfo.overflow){inference.push({skipped:'estimated context overflow',...windowInfo,messages:undefined});return '';}
   plan.state.memory.promptFloor=windowInfo.floor;
   options=chatOptions(current,FIXED_PROMPT,windowInfo.messages,tail);
  }else{const budget=plan.slot?Math.min(profile.history,360):profile.history;const recent=ctx||plan.advanced||plan.memoryContext?[]:boundedHistory(prior.slice(-profile.pairs*2),budget);options=chatOptions(current,plan.instruction,recent,user);}
  const t=performance.now();let res;const params={max_tokens:max,temperature:researchWindow?researchWindow.temperature:attempt?0.15:0.4,top_p:0.9,cache_prompt:free||!!researchWindow,stream:false};const call=recordCall(reviewCalls,options,params);
  try{res=await engine.createChatCompletion({...options,...params,abortSignal:signal});}
  catch(e){call.status='error';call.error=String(e.message||e);if(signal?.aborted||!free||!/context|kv.cache.full|too many tokens|prompt.*(?:long|large)/i.test(String(e.message||e)+' '+String(e.type||'')))throw e;inference.push({error:'context limit',included:windowInfo.included,estimate:windowInfo.estimate});return '';}
  inference.push({included:windowInfo?.included??0,stored:windowInfo?.stored??0,estimate:windowInfo?.estimate??null,promptTokens:res.usage?.prompt_tokens??null,cachedTokens:res.usage?.prompt_tokens_details?.cached_tokens??res.timings?.cache_n??null,completionTokens:res.usage?.completion_tokens??null,seconds:(performance.now()-t)/1000,cacheRequested:free||!!researchWindow});
  if(typeof res.usage?.completion_tokens==='number')tokens+=res.usage.completion_tokens;else tokenKnown=false;
  const candidate=visibleAnswer(res.choices?.[0]?.message?.content,current);finishCall(call,res,candidate,(performance.now()-t)/1000);return candidate;
 },{signal});result.trace.inference=inference;if(researchSettings?.active){result.trace.researchMode='controlled';result.trace.researchRevision=researchSettings.revision;}return {...result,tokens:tokenKnown?tokens:null};
}

const fixedCases=[
 ['opening','Food',[], 'Hello.'],
 ['specific','Food',[['I like ramen.','I love miso ramen. What kind do you like?']],'I put corn on it.'],
 ['question','Movies',[['I like movies.','I like science fiction movies.']],'Why do you like movies?'],
 ['self-disclosure','Movies',[],'What is your favorite movie?'],
 ['negative','Movies',[['I like movies.','Which movies do you like?']],"I don't like horror movies."],
 ['clarify','Food',[['I like ramen.','I love the rich taste of miso ramen.']],"I don't understand."],
 ['repeat','Food',[['I like ramen.','I love the rich taste of miso ramen.']],'Please say it again slowly.'],
 ['japanese','Movies',[['I like movies.','What kind of movie do you like?']],'日本語で助けて'],
 ['vocabulary','Movies',[['I like movies.','I watch movies at home.']],'How do you say 映画館 in English?'],
 ['topic-suggest','Movies',[['I like movies.','I like movies too.']],'Please suggest a topic.'],
 ['grammar','Movies',[],'I go to cinema yesterday.'],
 ['topic-change','Movies',[['I like movies.','What kind of movies do you like?']],"Let's talk about school."],
 ['ramen-known','Food',[],'Do you know ramen?'],
 ['ramen-flavor','Food',[],'What flavor of ramen do you like?'],
 ['repair-flavor','Food',[['What ramen do you like?','I like ramen.']],'I mean what flavor of ramen do you like.'],
 ['too-long','Food',[['I like ramen.','Ramen is a very popular food around the world. I have many thoughts about it.']],'You speak a lot.'],
 ['besides','Food',[['I like ramen.','Besides ramen, I like curry.']],'What do you mean by besides?'],
 ['ordinary-japanese','Movies',[],'映画が好きです。'],
 ['capability','Food',[],'Can you access the internet in real time?'],
 ['current-fact','Food',[],'Where is the newest ramen shop?'],
 ['correct-sentence','Movies',[],'I went to the movies yesterday.'],
 ['persona','Free talk',[],'Who are you?'],
 ['short-answer','Food',[['Yes.','Do you like soup?']],'I do not know.'],
 ['question-streak','Food',[['I like ramen.','What kind do you like?'],['Miso.','Do you like corn?']],'Yes, I do.']
];

// r15: 未使用の話題で、2回連続質問の8場面と、抑制不要の4対照を先頭に固定。
const revisedCases=[
 ['streak-library','Free talk',[['I went to the library.','What book did you read?'],['A comic book.','Did you enjoy it?']],'Yes. It was funny.'],
 ['streak-cycling','Free talk',[['I ride a bike.','Where do you ride?'],['Near my house.','Do you ride alone?']],'With my brother.'],
 ['streak-weather','Free talk',[['It was rainy.','What did you do?'],['I stayed home.','Did you play a game?']],'I drew a picture.'],
 ['streak-cooking','Food',[['I cooked dinner.','What did you make?'],['Soup.','Was it good?']],'My family liked it.'],
 ['streak-club','School life',[['I joined a club.','Which club?'],['The art club.','What do you draw?']],'Animals.'],
 ['streak-train','Free talk',[['I went to town.','How did you go?'],['By train.','Was it crowded?']],'Not very crowded.'],
 ['streak-music','Music',[['I heard a new song.','Was it fast?'],['Very fast.','Did you dance?']],'A little.'],
 ['streak-cinema','Movies',[['I saw a cartoon.','Who was with you?'],['My cousin.','Did your cousin like it?']],'Yes, we laughed a lot.'],
 ['control-statement','Free talk',[['I read a book.','Books are great.'],['It was a mystery.','I like mysteries too.']],'The ending surprised me.'],
 ['control-one-question','Food',[['I made lunch.','What did you make?']],'A sandwich.'],
 ['control-no-history','Music',[],'I practice the piano.'],
 ['control-question','Free talk',[['I saw a river.','Was the water clear?']],'Do you like rivers?'],
 ['new-repair','Free talk',[['I collect old postcards.','I like collecting vintage objects.']],"I don't understand."],
 ['new-repeat','Games',[['I play chess.','Chess needs patience.']],'Could you say that once more?'],
 ['new-translation','School life',[],'How do you say 運動会 in English?'],
 ['new-language','Free talk',[['I like walks.','I enjoy the fresh air.']],'日本語で説明して'],
 ['new-negative','Movies',[],"I don't like sad endings."],
 ['new-self-disclosure','Free talk',[],'What did you do last weekend?'],
 ['new-shorter','Free talk',[['I like birds.','Some birds fly a long way to find a warm place.']],'Your last reply was too long.'],
 ['new-web-report','Free talk',[],'I looked for pictures online yesterday.'],
 ['new-topic','Music',[['I like drums.','Drums can be loud.']],"Let's talk about hiking."],
 ['new-vocabulary','School life',[['I study at night.','A quiet room helps me focus.']],'What does focus mean?'],
 ['new-ordinary','Free talk',[],'The bus ride was too long.'],
 ['new-question','Free talk',[['My dog likes snow.','Snow is fun.']],'Do you like snow too']
];
// 採点対象と指示文の作成に用いた実測例を分ける。Nは定型文・自動再生成なし。
const intentCases=[
 ['I05','Free talk',[['I like mornings.','The streets are peaceful.']],'その意味を日本語で言って'],
 ['I10','Music',[],'I sometimes explain songs in Japanese.'],
 ['I01','Free talk',[['I went to the bakery.','Who did you go with?'],['My sister.','What did you buy?']],'A small cake.'],
 ['I02','Free talk',[['I played tennis.','Where?'],['At school.','Was it hot?']],'Very hot.'],
 ['I03','School life',[['We had a festival.','What did you do?'],['I played music.','Was it fun?']],'Yes. We played the guitar.'],
 ['I04','Games',[['I bought a game.','Which game?'],['A racing game.','Is it easy?']],'A little difficult.'],
 ['I06','Free talk',[['I like birds.','Some birds migrate in winter.']],'Could you put that into Japanese?'],
 ['I07','Free talk',[['I like photos.','I like photographing architecture.']],'I cannot understand that.'],
 ['I08','School life',[],'How do you say 忘れ物 in English?'],
 ['I09','Free talk',[['I enjoy reading.','Books help us relax.']],'What does relax mean?'],
 ['I11','Free talk',[['I like cats.','They sleep a lot.']],'Please say that again.'],
 ['I12','Food',[],'I like curry, but not very hot curry. How about you?']
];
const sequenceCases=[
 ['S01','Free talk',[],'Hello.'],['S02','Free talk',[],'I like pizza. How about you?'],['S03','Free talk',[],'Today I went to a shop.'],['S04','Free talk',[],'The movie was too long.'],['S05','Free talk',[],'I go to cinema yesterday.'],['S06','Free talk',[],'Yes, I do.'],['S07','Free talk',[],'映画が好きです。'],['S08','Free talk',[],'You speak a lot.'],['S09','Free talk',[],'What food do you like?'],['S10','Free talk',[],"I don't understand."]
];
function renderCompare(){
 $('researchCompareText').hidden=false;$('researchCompareText').value=JSON.stringify(compareReport,null,2);$('researchCompareSave').disabled=!compareReport?.records.length;
}
$('researchCompareSave').onclick=()=>{if(!compareReport)return;const url=URL.createObjectURL(new Blob([JSON.stringify(compareReport,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='alex-fixed-ab-'+compareReport.started.replace(/[:.]/g,'-')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);};
// Fixed independent cases, same inputs and alternating order. A/B preserve r6.
function compareVariants(name,cfg,level){
 const d=researchDefaults(cfg.modelKey),old=legacyDefaults();
 const common={...cfg,paramsEnabled:false,base:old.base,active:true,legacy:true,fixedMax:128,fixedTemperature:.4};
 const adaptive={...d,persona:cfg.persona,personaText:cfg.personaText,extra:cfg.extra,active:true,fixedMax:128,fixedTemperature:.4,params:{...d.params,temperature:.4}};
 const conditions={
  A:{...common,control:false,condition:'A'},B:{...common,control:true,condition:'B'},
  C:{...adaptive,control:false,paramsEnabled:false,condition:'C'},
  D:{...adaptive,control:false,paramsEnabled:false,condition:'D'},
  E:{...adaptive,control:true,paramsEnabled:false,condition:'E'},
  R:{...adaptive,control:false,paramsEnabled:false,questionRetry:true,condition:'R'},
  N:{...adaptive,control:false,paramsEnabled:false,questionRetry:false,condition:'N'},
  P:{...adaptive,control:false,paramsEnabled:true,autoLimits:true,questionRetry:false,condition:'P'}
 };
 return (name==='ABCDE'?['A','B','C','D','E']:name.split('')).map(id=>conditions[id]).filter(Boolean);
}
// 固定文脈の独立試験と連続会話試験は区別する。試行の履歴は同一IDへ集約し、失敗のみ再開できる。
$('researchCompare').onclick=async()=>{
 if(!ready||blockedResearch()||!$('teacherAdult').checked)return;
 const cfg=normalizeSettings({...research,active:true}),level=$('level').value,repeats=Number($('researchRepeat').value)||1;
 const suite=$('researchSuite').value,seq=suite==='sequence',variants=compareVariants(seq?'CEP':$('researchConditions').value,cfg,level);
 const cases=seq?sequenceCases:(suite==='legacy'?fixedCases:suite==='intent'?intentCases:revisedCases).slice(0,Number($('researchCases').value)||12);
 compareReport={schema:'alex.fixed-ab.v2',version:'0.4.7',caseSet:suite,started:new Date().toISOString(),model:models[current].name,profile:activeConfig,settings:cfg,level,repeats,conditions:variants.map(v=>v.condition),planned:cases.length*variants.length*repeats,records:[],status:'running'};
 compareJobs=[];
 if(seq){for(let k=0;k<repeats;k++)for(const settings of (k%2?[...variants].reverse():variants))for(const [id,topic,pairs,input] of cases)compareJobs.push({repetition:k+1,caseId:id,topic,pairs,input,condition:settings.condition,settings});}
 else for(let k=0;k<repeats;k++)for(const [i,[id,topic,pairs,input]] of cases.entries())for(const settings of ((i+k)%2?[...variants].reverse():variants))compareJobs.push({repetition:k+1,caseId:id,topic,pairs,input,condition:settings.condition,settings});
 await executeComparison();
};
$('researchCompareResume').onclick=()=>executeComparison();
$('researchSuite').onchange=()=>{if($('researchSuite').value==='sequence')$('researchRepeat').value='5';};
async function executeComparison(){
 if(!ready||blockedResearch()||!compareReport||compareReport.model!==models[current]?.name)return;
 const seq=compareReport.caseSet==='sequence',level=compareReport.level;
 busy=true;comparisonRunning=true;controller=new AbortController();controls();const signal=controller.signal;
 compareReport.status='running';let paused=false;
 try{for(const job of compareJobs){
  const key=recordKey(job),old=compareReport.records.find(r=>recordKey(r)===key);if(old?.status==='complete')continue;
  if(signal.aborted)break;
  // 連続会話は条件ごとの履歴。前のターンが失敗した場合は後続を実行しない。
  let pairs=job.pairs;
  if(seq){const previous=compareJobs.filter(j=>j.repetition===job.repetition&&j.condition===job.condition&&j.caseId<job.caseId);const completed=previous.map(j=>compareReport.records.find(r=>recordKey(r)===recordKey(j)));if(completed.some(r=>r?.status!=='complete'))continue;pairs=completed.map(r=>[r.input,r.reply]);}
  const {caseId:id,topic,input,settings}=job;
  const records=pairs.map(([user,answer])=>({user,answer,level,topic})),prior=records.flatMap(r=>[{role:'user',content:r.user},{role:'assistant',content:r.answer}]),last=records.at(-1)?.answer||'';
  let retry429=0,entry;const priorAttempts=old?[...(old.previousRuns||[]),{...old,previousRuns:undefined}]:[];
  do{
   const complete=compareReport.records.filter(r=>r.status==='complete').length;
   $('researchCompareStatus').textContent=(complete+1)+'/'+compareReport.planned+' 実行中 / '+id+' / 条件 '+settings.condition;
   const calls=[],t=performance.now();entry={repetition:job.repetition,caseId:id,topic,prior,input,condition:settings.condition,control:settings.control,prompt:(settings.legacy?legacySystemPrompt:systemPrompt)(settings,level,topic),settings,calls,previousRuns:priorAttempts.slice()};
   try{const r=await runDialogue(input,'normal',null,stateFromRecords(records),level,topic,prior,last,signal,calls,settings);entry.reply=r.text;entry.trace=r.trace;entry.status='complete';}
   catch(e){entry.status=signal.aborted?'aborted':'error';entry.error=String(e.message||e);entry.httpStatus=e.status??null;}
   entry.seconds=(performance.now()-t)/1000;
   const at=compareReport.records.findIndex(r=>recordKey(r)===key);if(at<0)compareReport.records.push(entry);else compareReport.records[at]=entry;
   if(entry.status==='complete'||signal.aborted||entry.httpStatus!==429)break;
   if(!trialMode()){paused=true;break;}
   // 日次上限・管理者停止は待たずに保存。分次制限は60秒後に同じ場面を再試行。
   const budget=await refreshTrialStatus();
   if(trialRemaining===0||budget?.stopped||retry429>=1){paused=true;break;}
   retry429++;priorAttempts.push({...entry,previousRuns:undefined});
   for(let left=60;left>0;left--){$('researchCompareStatus').textContent='429：同じ場面を '+left+' 秒後に再試行';setStatus('比較試験：'+left+' 秒待機中');await waitAbort(1000,signal);}
  }while(!signal.aborted);
  if(paused||signal.aborted)break;
 }
 const good=compareReport.records.filter(r=>r.status==='complete').length;
 compareReport.status=signal.aborted?'stopped':paused?'paused':good===compareReport.planned?'complete':'complete-with-errors';
 }catch(e){compareReport.status=signal.aborted?'stopped':'error';compareReport.error=String(e.message||e);}
 finally{compareReport.ended=new Date().toISOString();compareReport.summary=summarizeComparison(compareReport.records);if(seq)compareReport.sequentialSummary=summarizeSequential(compareReport.records);renderCompare();const good=compareReport.records.filter(r=>r.status==='complete').length;$('researchCompareStatus').textContent=compareReport.status+' / '+good+'/'+compareReport.planned+' 件成功。未完了・失敗は再実行できます。';setStatus('比較試験：'+compareReport.status+' / '+good+'/'+compareReport.planned+' 件成功');controller=null;busy=false;comparisonRunning=false;controls();}
};

function showTrace(trace){$('dialogueTrace').textContent=`意図: ${trace.intent} / フレーム: ${trace.frame} / 話題: ${trace.topic} / テーマ: ${trace.referenceMemory?`${trace.referenceMemory.focus||trace.theme?.label||'資料'}（資料セッション）`:`${trace.theme?.label||'—'} (${trace.theme?.turns??0}/10往復・${trace.theme?.reason||'—'})`} / 英語上限: ${trace.limit} / LLM ${trace.calls}回 / 一文の出所: ${trace.slotSource||'なし'}${trace.fallback?' / 代替応答':''}\n${trace.discourse?'談話: '+JSON.stringify(trace.discourse)+'\n':''}記憶: ${trace.referenceMemory?.retained??trace.memory?.retained??0}/内部記憶（API入力は最大25往復）${trace.referenceMemory?`（資料会話の確定ターン数・直近入力 ${trace.referenceMemory.included??0} 往復）`:''} / ${trace.memory?.known?.join(', ')||'—'}\n意味監査: ${JSON.stringify(trace.semantic??null)} / 対話行為: ${trace.acts?.join(',')||'—'} / 記憶根拠: ${trace.recallSource||'—'}\nハンドオフ: ${JSON.stringify(trace.handoff??null)}\n具体的反応: ${JSON.stringify(trace.feedback??null)} / ${trace.feedbackApplied||'—'} / モデル経路: ${trace.modelTier||'—'} / 文抽出: ${JSON.stringify(trace.salvage??null)}\n推論計測: ${JSON.stringify(trace.inference||[])}\n質問枠: ${trace.question||'なし'} / ${trace.questionType||'—'} / 展開: ${trace.branch||'—'}\n指示: ${trace.prompt||'JS処理'}\n${trace.attempts.map((a,i)=>`生成${i+1}: ${a.raw||'（空）'}\n検査: ${a.issues.join(', ')||'通過'}`).join('\n')}`;}
// 検索ONのときは通常の会話制御・CEFR・人格から独立した経路を使用する。
$('webSearch').onchange=()=>{const on=$('webSearch').checked;$('webSearchNotice').hidden=!on;$('message').maxLength=on?600:240;$('message').placeholder=on?'(入力例) 八戸えんぶりとは？':'(入力例) I like ramen.';};
async function runWebAnswer(input,signal,calls){
 const requestedProvider=$('webProvider').value;const t=performance.now();
 const refs=await searchWeb(input,signal,fetch,requestedProvider);const provider=refs[0]?.location?.startsWith('Wikipedia')?'wiki':'web';const searchMs=Math.round(performance.now()-t);
 const options={messages:[{role:'system',content:SEARCH_SYSTEM},{role:'user',content:sourcePrompt(input,refs)}]};
 const params={max_tokens:256,temperature:.2,top_p:.9,cache_prompt:false,stream:false};
 const call=recordCall(calls,options,params),started=performance.now();
 let result;try{result=await engine.createChatCompletion({...options,...params,abortSignal:signal});}catch(e){call.status='error';call.error=String(e.message||e);throw e;}
 const answer=visibleAnswer(result.choices?.[0]?.message?.content,current);finishCall(call,result,answer,(performance.now()-started)/1000);
 if(!answer)throw Error('検索回答を生成できませんでした。');
 const trace={intent:'web-search',frame:'一般検索',topic:'Web',limit:'CEFR制限なし・生成上限256 tokens',calls:1,attempts:[{raw:answer,issues:[]}],fallback:false,slotSource:'web-model',prompt:SEARCH_SYSTEM,search:{provider:provider==='wiki'?'Wikipedia':'Purili',requestedProvider,searchMs,refs},inference:[]};
 return {answer,refs,trace};
}
async function send(text,mode='normal'){
 text=text.trim().slice(0,$('webSearch').checked?600:240);
 // 相談案内はLLMの応答とは分けて表示する。引用や語義質問ではなく、明示的な一人称の表明を対象にする。
 $('crisisHelp').hidden=!/^(?:i (?:don[’']?t want to live(?: anymore)?|want to die|want to kill myself|am thinking about suicide)|(?:もう)?(?:死にたい|生きていたくない|自殺したい))[.!。！?？ \s]*$/i.test(text);if(!ready||busy||recognition||preparing||!text)return;if(!$('teacherAdult').checked||isCloud(current)&&!byokKey){setStatus('研究利用の確認・APIキーが必要です。',true);return;}
 clearLiveTimer();stopTTS();$('cloudConversationError').hidden=true;$('cloudBackup').hidden=true;const isFree=sourceManager.mode()==='free',settings=isFree&&research.active?normalizeSettings(research):null,rawMode=!!settings&&!settings.control,directMode=!!settings;if(settings)switchPersonaContext(settings);if(isFree&&!directMode&&rawSinceControl)restoreControlledState();busy=true;controller=new AbortController();controls();const userBubble=bubble('user',text);const restoreInput=!voiceMode()&&mode==='normal';const review=beginReview(reviewLog,{input:text,mode,level:$('level').value,topic:$('topic').value,sourceMode:sourceManager.mode(),model:models[current]?.name,config:activeConfig,previousHandoff:directMode?null:dialogueState.handoff||null,historyBefore:history.length/2,research:{active:!!settings,control:!rawMode,applied:settings,systemPrompt:settings?systemPrompt(settings,$('level').value,$('topic').value):null,promptProfile:settings?.profileId||null,scope:isFree?'free':'reference'}});const started=performance.now();let reviewResult={status:'aborted',reply:null,trace:null};
 try{
 if($('webSearch').checked){
   review.research.scope='web-search';review.research.systemPrompt=SEARCH_SYSTEM;review.research.cefrApplied=false;review.research.control=false;review.research.applied=null;
   setStatus('インターネットを検索・回答中…');const r=await runWebAnswer(text,controller.signal,review.calls);
   if(controller.signal.aborted)throw new DOMException('Stopped','AbortError');
   bubble('assistant',r.answer,r.refs);showTrace(r.trace);reviewResult={status:'committed',reply:r.answer,trace:r.trace,refs:r.refs};$('metrics').textContent='Web検索・一般回答 / '+((performance.now()-started)/1000).toFixed(2)+'秒';setStatus('検索回答完了。参照元を確認できます。');if(voiceMode())speak(r.answer);return;
 }
 const profile=activeConfig?.profile||requestedProfile();const recent=settings?freePrior():history.slice(-(sourceManager.mode()==='free'?Math.min(8,profile.pairs):profile.pairs)*2);
 // Meta-requests do not depend on RAG retrieval. Vocabulary in a reference is still handled via the reference.
 const intent=directMode?{id:'raw'}:classify(text,lastAnswer,mode);const ragMode=sourceManager.mode();
 const bypass=['simpler','slower','repeat'].includes(intent.id);const ctx=directMode||bypass?null:sourceManager.context(text,intent.id==='help'?'help':mode,intent.id,$('level').value);
 if(ctx?.missing){const policy=makePolicy({user:text,mode,level:$('level').value,rag:ragMode,prior:recent});const answer=enforceAnswer(ctx.message,policy).text;bubble('assistant',answer);lastAnswer=answer;remember(text,answer);pauseLive();$('metrics').textContent='資料検索：LLM 0回 / '+ctx.route;setStatus('資料を確認してください。');const trace={intent:intent.id,frame:'RAG: '+(ctx.route||'no-match'),topic:'資料',limit:policy.limit,calls:0,attempts:[],fallback:true,handoff:null};showTrace(trace);trace.handoff={kind:'reference',status:'no-evidence',events:['prepared','fallback','released'],released:true,commitStatus:'committed'};showTrace(trace);reviewResult={status:'committed',reply:answer,trace};if(voiceMode())speak(answer);return;}
 const t=performance.now();setStatus(`${models[current].label}：会話を準備しています…`);
 // A meta-request keeps the active source mode in state, without retrieving new evidence.
 const result=await runDialogue(text,mode,ctx||(bypass&&ragMode!=='free'?{mode:ragMode}:null),dialogueState,$('level').value,$('topic').value,recent,lastAnswer,controller.signal,review.calls,settings);reviewResult.trace=result.trace;
 if(settings){review.research.systemPromptPreview=review.research.systemPrompt;review.research.systemPrompt=review.calls[0]?.messages?.[0]?.content??null;review.research.activeTopic=result.trace.topic;}
 if(controller.signal.aborted)throw new DOMException('Stopped','AbortError');
 if(ctx&&!sourceManager.isCurrent(ctx)){reviewResult.status='source-changed';setStatus('資料が変更されたため、回答を確定しませんでした。もう一度送信してください。');return;}
 const answer=result.text;dialogueState=result.state;if(result.trace.intent==='slower'){const rate=Math.max(.5,Math.round((Number($('rate').value)-.10)*100)/100);$('rate').value=String(rate);updateRate();}remember(text,answer);if(isFree)commitFree(text,answer,$('level').value,$('topic').value,directMode);lastAnswer=answer;sourceManager.commit(ctx,answer,result.trace);bubble('assistant',answer,result.trace.intent==='repeat'?(transcriptEntries.slice(0,-1).reverse().find(x=>x.role==='assistant')?.refs||[]):ctx?.refs||[]);if(ctx?.route)result.trace.frame+=' / RAG: '+ctx.route;result.trace.handoff={...(result.trace.handoff||{kind:directMode?(settings.control?'adaptive':'raw'):'reference',route:ctx?.route||null,previousReply:review.previousHandoff?.answer||null,events:['prepared','reply-selected','released'],released:true}),commitStatus:'committed'};showTrace(result.trace);reviewResult={status:'committed',reply:answer,trace:result.trace,refs:ctx?.refs||[],handoffAfter:directMode?null:dialogueState.handoff||null};
 const sec=(performance.now()-t)/1000,n=result.tokens;
 $('metrics').textContent=`応答全体 ${sec.toFixed(2)} 秒 / LLM ${result.trace.calls}回${typeof n==='number'?` / ${n} tokens`:''} / ${result.trace.intent}${result.trace.inference?.length?' / 入力 '+(result.trace.inference.at(-1).promptTokens??'不明')+'・再利用 '+(result.trace.inference.at(-1).cachedTokens??'不明')+' tokens':''}${result.trace.fallback?' / 代替応答':''}`;
 setStatus('会話できます。');if(voiceMode())speak(answer);
 }catch(e){reviewResult.status=controller.signal.aborted?'aborted':'error';reviewResult.error=String(e.message||e);reviewResult.attempts=e.attempts??null;reviewResult.httpStatus=e.status??null;if(controller.signal.aborted&&!voiceMode()&&restoreInput&&!$('message').value)$('message').value=text;if(!controller.signal.aborted){if(!$('message').value)$('message').value=text;userBubble.classList.add('failed-turn');const notice=document.createElement('div');notice.className='failed-note';notice.textContent='応答なし：入力を保持しています（再送可）';userBubble.append(notice);const entry=transcriptEntries.at(-1);if(entry?.role==='user')entry.status='failed';if(!trialMode()&&e.code==='network_or_cors'&&$('cloudRoute').value==='direct'){$('relayFallback').hidden=false;$('modelSelectionToggle').open=true;}if(e.status===503||(!trialMode()&&e.status===429)){$('cloudDiagnosisResult').textContent='会話リクエスト：'+e.message;showCloudBackup(current,e.message);}}console.error(e);setStatus(controller.signal.aborted?'生成を停止しました。':'生成エラー：'+(e.message||e),!controller.signal.aborted);pauseLive();}
 finally{if(reviewResult.status!=='committed'){for(const c of review.calls)if(c.status==='started')c.status=reviewResult.status;reviewResult.handoffAfter=directMode?null:dialogueState.handoff||null;reviewResult.lifecycle=['prepared',reviewResult.status,'released'];}endReview(reviewLog,review,{...reviewResult,seconds:(performance.now()-started)/1000,historyAfter:history.length/2});refreshReview();controller=null;busy=false;controls();if(restoreInput&&!voiceMode()&&!$('message').disabled&&(document.activeElement===document.body||document.activeElement===$('send')||document.activeElement===$('message')||document.activeElement===$('stop'))) $('message').focus({preventScroll:true});scheduleLive();}
}
function remember(user,answer){history.push({role:'user',content:user},{role:'assistant',content:answer});history=history.slice(-50);}
const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
// 端末の軽量な認識と、より高精度な英語用Whisperを別々に選べるようにする。
const whisperLabels={auto:'Whisper Tiny（日英自動・約41MB）',tinyEn:'Whisper Tiny.en（英語・約41MB）',baseEn:'Whisper Base.en（英語・約77MB）'};
const usesWhisper=()=>Object.hasOwn(whisperLabels,$('lang').value);
const voiceSupported=()=>usesWhisper()?!!(navigator.mediaDevices?.getUserMedia&&window.MediaRecorder&&window.AudioContext&&window.Worker):!!SR;
// Kokoroの英米音声は話者別に比較できる。端末音声はインストール済みのものだけ表示。
const kokoroVoices=[['am_michael','Michael（米国・男性）'],['am_adam','Adam（米国・男性）'],['af_heart','Heart（米国・女性）'],['af_bella','Bella（米国・女性）'],['bm_george','George（英国・男性）'],['bf_emma','Emma（英国・女性）']];
const savedVoice={native:'',kokoro:'am_michael'};
function refreshVoices(){
 const select=$('voiceSelect'),mode=$('ttsEngine').value;select.replaceChildren();
 const add=(value,text)=>{const o=document.createElement('option');o.value=value;o.textContent=text;select.append(o);};
 if(mode==='kokoro')for(const [id,name] of kokoroVoices)add(id,name);
 else{
  add('','自動選択（端末内）');
  const voices=(window.speechSynthesis?.getVoices()||[]).filter(v=>v.localService&&/^en/i.test(v.lang));
  for(const v of voices)add(v.voiceURI,`${v.name} (${v.lang})`);
 }
 if([...select.options].some(o=>o.value===savedVoice[mode]))select.value=savedVoice[mode];
}
window.speechSynthesis?.addEventListener('voiceschanged',refreshVoices);refreshVoices();
$('voiceSelect').onchange=()=>{savedVoice[$('ttsEngine').value]=$('voiceSelect').value;};
$('ttsEngine').onchange=()=>{stopTTS();if($('ttsEngine').value==='native')closeKokoro();refreshVoices();$('ttsEngineNote').textContent=$('ttsEngine').value==='kokoro'?'初回約92MB＋ライブラリ。試聴で準備。':'追加ダウンロード不要。';$('ttsStatus').textContent='';controls();};
$('voicePreview').onclick=()=>{if(voiceMode()&&!busy&&!recognition&&!preparing&&!live)speak('Hello! I am Alex. Nice to meet you. What do you like to do in your free time?');};
$('voicePreviewStop').onclick=()=>{pauseLive();stopTTS();$('ttsStatus').textContent='読み上げを停止しました。';voiceStatus('読み上げを停止しました。');};
$('lang').onchange=()=>{if(asrReady&&asrModel!==$('lang').value)closeASR();if(usesWhisper())$('allowCloud').checked=false;controls();$('asrStatus').textContent=usesWhisper()?(asrReady?'準備完了：'+whisperLabels[$('lang').value]:whisperLabels[$('lang').value]+'：初回はモデルとライブラリを取得。'):'ブラウザ認識：端末内認識を優先。';};
function logVoice(message){const el=$('voiceLog');el.textContent=(el.textContent+`[${new Date().toLocaleTimeString()}] ${message}\n`).split('\n').slice(-45).join('\n');}
function voiceStatus(message){$('voiceStatus').textContent=message;logVoice(message);}
function clearLiveTimer(){clearTimeout(liveTimer);liveTimer=null;}
function pauseLive(){live=false;clearLiveTimer();controls();}
function scheduleLive(){clearLiveTimer();if(!voiceMode()||!live||!ready||busy||tts||recognition||preparing)return;liveTimer=setTimeout(()=>{liveTimer=null;if(voiceMode()&&live&&!busy&&!tts&&!recognition&&!preparing&&ready)mic(true);},500);}
// 音声合成・再生を一つのライフサイクルにまとめ、半二重会話中のマイク再開を保証する。
let kokoroWorker=null,kokoroReady=false,kokoroPending=null,kokoroId=0,kokoroContext=null,kokoroSource=null;
function closeKokoro(reason='音声合成を中止しました。'){
 if(kokoroPending){const p=kokoroPending;kokoroPending=null;clearTimeout(p.timer);p.reject(Error(reason));}
 kokoroWorker?.terminate();kokoroWorker=null;kokoroReady=false;
}
function callKokoro(type,extra={}){
 if(kokoroPending)throw Error('読み上げ処理中です。');
 if(!kokoroWorker){
  kokoroWorker=new Worker(new URL('tts-worker.js?v=0.4.5r11',document.baseURI),{type:'module'});
  kokoroWorker.onmessage=({data:m})=>{
   const p=kokoroPending;if(!p||m.id!==p.id)return;
   if(m.type==='progress'){const progress=Number.isFinite(m.progress)?Math.round(m.progress)+'%':'';$('ttsStatus').textContent='Kokoro準備：'+(m.file||m.status||'')+' '+progress;return;}
   kokoroPending=null;clearTimeout(p.timer);m.type==='error'?p.reject(Error(m.message)):p.resolve(m);
  };
  kokoroWorker.onerror=e=>closeKokoro(e.message||'Kokoro起動失敗');
 }
 const id=++kokoroId;return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>closeKokoro('Kokoroの処理がタイムアウトしました。'),type==='prepare'?600000:90000);
  kokoroPending={id,resolve,reject,timer};try{kokoroWorker.postMessage({id,type,...extra});}catch(e){closeKokoro(e.message);}
 });
}
$('releaseTTS').onclick=()=>{if(busy||preparing||recognition||tts||live)return;closeKokoro();$('ttsStatus').textContent='メモリを解放しました（取得済みファイルは再利用します）。';controls();};
function stopTTS(){
 speechEpoch++;tts=false;utterance=null;window.speechSynthesis?.cancel();
 if(kokoroPending)closeKokoro();
 if(kokoroSource){try{kokoroSource.stop();}catch{}kokoroSource=null;}
 if(kokoroContext){kokoroContext.close().catch(()=>{});kokoroContext=null;}
 controls();
}
function nativePart(part,voice,epoch){
 return new Promise((resolve,reject)=>{
  if(epoch!==speechEpoch||!voiceMode()){resolve();return;}
  const u=new SpeechSynthesisUtterance(part.text);utterance=u;u.voice=voice;u.lang=voice.lang;u.rate=Number($('rate').value);
  u.onstart=()=>{if(epoch===speechEpoch)voiceStatus('Alexが発話中：'+voice.name);};
  u.onend=resolve;u.onerror=e=>reject(Error(e.error));speechSynthesis.speak(u);
 });
}
async function kokoroPart(part,epoch){
 if(!kokoroReady){
  voiceStatus('Kokoroを準備中…（初回モデル取得）');$('ttsStatus').textContent='Kokoro準備中…';
  await callKokoro('prepare');if(epoch!==speechEpoch)return;
  kokoroReady=true;
 }
 const began=performance.now();voiceStatus('Kokoroで音声を生成中…');
 const res=await callKokoro('generate',{text:part.text,voice:$('voiceSelect').value,speed:Number($('rate').value)});
 if(epoch!==speechEpoch)return;
 if(!res.audio?.length||!Number.isFinite(res.rate)||res.rate<=0)throw Error('音声波形を取得できませんでした。');
 const ctx=kokoroContext;if(!ctx)throw Error('音声出力が停止されました。');
 await Promise.race([ctx.resume(),new Promise((_,reject)=>setTimeout(()=>reject(Error('音声再生が許可されていません。試聴ボタンで再開してください。')),4000))]);
 if(epoch!==speechEpoch)return;
 const buffer=ctx.createBuffer(1,res.audio.length+Math.round(res.rate*.15),res.rate);buffer.copyToChannel(res.audio,0); // 語尾に150msの余白
 const node=ctx.createBufferSource();kokoroSource=node;node.buffer=buffer;node.connect(ctx.destination);
 $('ttsStatus').textContent=`Kokoro / 生成 ${((performance.now()-began)/1000).toFixed(2)}秒 / 音声 ${(res.audio.length/res.rate).toFixed(2)}秒`;
 voiceStatus('Alexが発話中：Kokoro '+$('voiceSelect').selectedOptions[0].textContent);
 await new Promise((resolve,reject)=>{node.onended=resolve;try{node.start();}catch(e){reject(e);}});
 if(kokoroSource===node)kokoroSource=null;
}
async function speak(text){
 if(!voiceMode())return;
 clearLiveTimer();stopTTS();const epoch=speechEpoch;
 const useKokoro=$('ttsEngine').value==='kokoro';
 try{
  if(useKokoro){
   if(!window.AudioContext||!window.Worker)throw Error('Kokoroはこのブラウザに対応していません。');
   // ユーザー操作による再生許可を早めに確保する（モデル取得後に再生開始）。
   kokoroContext=new AudioContext();kokoroContext.resume().catch(()=>{});
  }
  const voices=(window.speechSynthesis?.getVoices()||[]).filter(v=>v.localService),en=voices.filter(v=>/^en/i.test(v.lang)),ja=voices.filter(v=>/^ja/i.test(v.lang));
  const english=en.find(v=>v.voiceURI===$('voiceSelect').value)||en.find(v=>/enhanced|premium|natural/i.test(v.name)&&/^en[-_]US/i.test(v.lang))||en.find(v=>/^en[-_]US/i.test(v.lang))||en[0];
  const japanese=ja.find(v=>/^ja[-_]JP/i.test(v.lang))||ja[0];
  const parts=speechSegments(text),missingJa=parts.some(p=>p.lang==='ja')&&!japanese;
  if(!useKokoro&&parts.some(p=>p.lang!=='ja')&&!english)throw Error('端末内の英語音声がありません。Kokoroを選ぶか、端末設定で英語音声を追加してください。');
  tts=true;controls();
  if(missingJa)logVoice('日本語部分は文字表示のみ（端末内の日本語音声なし）。');
  for(const part of parts){
   if(epoch!==speechEpoch||!voiceMode())return;
   if(part.lang==='ja'){if(japanese)await nativePart(part,japanese,epoch);}
   else if(useKokoro)await kokoroPart(part,epoch);
   else await nativePart(part,english,epoch);
  }
  if(epoch!==speechEpoch)return;
  tts=false;utterance=null;if(kokoroContext){kokoroContext.close().catch(()=>{});kokoroContext=null;}
  voiceStatus(missingJa?'Alexの発話が終了しました（日本語は文字表示のみ）。':'Alexの発話が終了しました。');controls();scheduleLive();
 }catch(e){if(epoch!==speechEpoch)return;stopTTS();pauseLive();$('ttsStatus').textContent='読み上げエラー：'+e.message;voiceStatus('読み上げエラー：'+e.message+'（読み上げエンジンを切り替えて再試行できます）');}
}
async function localState(lang){if(!SR)return 'unsupported';const r=new SR();if(!('processLocally'in r)||typeof SR.available!=='function')return 'unsupported';try{return await Promise.race([SR.available({langs:[lang],processLocally:true}),new Promise(resolve=>setTimeout(()=>resolve('unknown'),3500))]);}catch(e){logVoice('端末内認識の確認に失敗：'+e.message);return 'unknown';}}
const recognitionErrors={'not-allowed':'マイクが許可されていません。Chromeのサイト設定とmacOSのマイク権限を確認してください。','service-not-allowed':'音声認識サービスが許可されていません。ブラウザや学校の管理設定を確認してください。','audio-capture':'マイクが見つからないか使用できません。入力装置を確認してください。','network':'外部音声認識への通信に失敗しました。接続や学校のネットワーク制限を確認してください。','no-speech':'音声を検出できませんでした。もう一度話してください。','language-not-supported':'認識言語が非対応、または端末内言語パックが未準備です。','aborted':'音声認識を中止しました。'};
function cancelMic(){micEpoch++;if(asrPending&&preparing){closeASR();$('asrStatus').textContent='準備を中止しました。';}clearTimeout(micTimer);micTimer=null;const r=recognition;recognition=null;$('micLevel').value=0;$('micLevelText').textContent='停止中';stopMicNow=null;preparing=false;if(r)try{r.abort();}catch{}controls();}
let asrWorker=null,asrReady=false,asrModel=null,asrId=0,asrPending=null;
function closeASR(reason='音声処理を中止しました。'){if(asrPending){const p=asrPending;asrPending=null;clearTimeout(p.timer);p.reject(Error(reason));}asrWorker?.terminate();asrWorker=null;asrReady=false;asrModel=null;}
function callASR(type,extra={},transfer=[]){
 if(asrPending)throw Error('音声処理が実行中です。');
 if(!asrWorker){asrWorker=new Worker(new URL('asr-worker.js?v=0.4.5r11',document.baseURI),{type:'module'});asrWorker.onmessage=({data:m})=>{
  const p=asrPending;if(!p||m.id!==p.id)return;
  if(m.type==='progress'){if(Number.isFinite(m.progress))$('asrStatus').textContent=`音声モデル準備：${m.file||''} ${Math.round(m.progress)}%`;else $('asrStatus').textContent=`音声モデル準備：${m.file||m.status||''}`;return;}
  asrPending=null;clearTimeout(p.timer);m.type==='error'?p.reject(Error(m.message)):p.resolve(m);
 };asrWorker.onerror=e=>{logVoice('Whisper worker: '+e.message);closeASR('Whisper worker: '+(e.message||'起動失敗')); };}
 const id=++asrId;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{closeASR(type==='prepare'?'Whisperモデルの準備がタイムアウトしました。':'Whisperの文字起こしがタイムアウトしました。');},type==='prepare'?600000:90000);asrPending={id,resolve,reject,timer};try{asrWorker.postMessage({id,type,...extra},transfer);}catch(e){closeASR(e.message||String(e));}});
}
async function prepareASR(){
 if(!voiceMode())return false;
 if(asrReady&&asrModel===$('lang').value){voiceStatus('準備済み：'+whisperLabels[asrModel]);return true;}
 if(preparing||busy||recognition)return false;
 if(!voiceSupported()){voiceStatus('マイク録音またはWeb Workerが非対応です。HTTPSのChromeなどで開いてください。');return false;}
 const model=$('lang').value;if(!confirm(whisperLabels[model]+' と実行ライブラリを取得します。録音は端末内で処理します。開始しますか？'))return false;
 const epoch=++micEpoch;preparing=true;controls();voiceStatus(whisperLabels[model]+' を準備中…');$('asrStatus').textContent='Whisperを読み込み中…';
 try{await callASR('prepare',{model});if(epoch!==micEpoch)return false;asrReady=true;asrModel=model;$('asrStatus').textContent='準備完了：'+whisperLabels[model]+'（CPU・端末内）';voiceStatus('認識を準備しました。「話す」を押してください。');return true;}
 catch(e){if(epoch!==micEpoch)return false;closeASR();$('asrStatus').textContent='準備失敗。再試行するか英語／日本語のブラウザ認識を選択してください。';voiceStatus('Whisper準備エラー：'+e.message);return false;}
 finally{if(epoch===micEpoch){preparing=false;controls();}}
}
async function pcm16(blob,ctx){const decoded=await ctx.decodeAudioData(await blob.arrayBuffer());const n=Math.max(1,Math.round(decoded.duration*16000));const offline=new OfflineAudioContext(1,n,16000);const src=offline.createBufferSource();src.buffer=decoded;src.connect(offline.destination);src.start();return (await offline.startRendering()).getChannelData(0);}
async function mic(automatic=false){
 if(!voiceMode())return;
 if(recognition){stopMicNow?.();return;}if(busy||preparing)return;
 if(!usesWhisper()){return nativeMic(automatic);}
 clearLiveTimer();if(tts)stopTTS();
 if(!asrReady){pauseLive();await prepareASR();return;}
 if(!voiceSupported()){pauseLive();voiceStatus('マイク録音非対応。HTTPSとブラウザを確認してください。');return;}
 const epoch=++micEpoch;preparing=true;controls();voiceStatus('マイクの許可を確認しています…');
 let stream,ctx,rec,timer,session,stopped=false,heard=false,lastLoud=0,start=0,peak=0,chunks=[];
 const active=()=>epoch===micEpoch;
 const cleanup=()=>{clearInterval(timer);if(stream)stream.getTracks().forEach(t=>t.stop());$('micLevel').value=0;$('micLevelText').textContent='停止中';};
 const close=()=>{cleanup();if(ctx&&ctx.state!=='closed')ctx.close().catch(()=>{});};
 try{
  // Begin permission request immediately after user interaction.
  stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
  if(!active()){close();return;}
  ctx=new AudioContext();await ctx.resume();if(!active()){close();return;}
  const analyser=ctx.createAnalyser();analyser.fftSize=1024;ctx.createMediaStreamSource(stream).connect(analyser);const wave=new Float32Array(analyser.fftSize);
  rec=new MediaRecorder(stream);session={transcribing:false,abort(){stopped=true;close();if(rec.state!=='inactive')try{rec.stop();}catch{}if(asrPending){closeASR();$('asrStatus').textContent='音声処理を中止しました。次回は再準備してください（保存済みファイルを再利用）。';}}};
  recognition=session;preparing=false;controls();
  rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
  rec.onerror=e=>{if(!active())return;cancelMic();pauseLive();voiceStatus('録音エラー：'+(e.error?.message||'録音に失敗'));};
  rec.onstop=async()=>{
   cleanup();if(!active()||recognition!==session){close();return;}
   session.transcribing=true;controls();voiceStatus('Whisperで文字起こし中…（端末内）');
   try{
    if(!heard&&peak<.008)throw Error('マイク入力が小さいか、無音でした。入力レベルとマイク権限を確認してください。');
    const audio=await pcm16(new Blob(chunks,{type:rec.mimeType}),ctx);close();if(!active())return;
    if(audio.length<4000)throw Error('録音が短すぎます。もう一度話してください。');
    const started=performance.now();const result=await callASR('transcribe',{audio},[audio.buffer]);if(!active())return;
    const text=String(result.text||'').trim().slice(0,240);if(!text)throw Error('文字起こし結果が空でした。もう一度話してください。');
    recognition=null;stopMicNow=null;$('message').value=text;$('transcript').textContent=text;controls();
    voiceStatus('文字起こし完了 / '+whisperLabels[asrModel]+'（推定：'+(/[\u3040-\u30ff\u3400-\u9fff]/.test(text)?'日本語を含む':'英語など')+`） / ${((performance.now()-started)/1000).toFixed(1)}秒`);
    if(ready&&($('autoSend').checked||live)){$('message').value='';send(text);}else $('message').focus();
   }catch(e){if(!active())return;recognition=null;stopMicNow=null;pauseLive();voiceStatus('文字起こしエラー：'+e.message);controls();}finally{close();}
  };
  stopMicNow=()=>{if(stopped||!active()||rec.state==='inactive')return;stopped=true;clearInterval(timer);session.transcribing=true;controls();voiceStatus('録音を終了しています…');rec.stop();};
  rec.start();start=lastLoud=performance.now();voiceStatus('🎙 聞いています（'+whisperLabels[asrModel]+'）。話し終わると自動で文字起こしします。');
  timer=setInterval(()=>{if(!active()||stopped)return;analyser.getFloatTimeDomainData(wave);let sum=0;for(const x of wave)sum+=x*x;const rms=Math.sqrt(sum/wave.length);peak=Math.max(peak,rms);$('micLevel').value=Math.min(1,rms*7);$('micLevelText').textContent=`${Math.round(Math.min(1,rms*7)*100)}%`;const now=performance.now();if(rms>.012){heard=true;lastLoud=now;}if((heard&&now-lastLoud>1700)||(!heard&&now-start>12000)||now-start>20000)stopMicNow?.();},100);
 }catch(e){close();if(active()){cancelMic();pauseLive();voiceStatus('マイク開始エラー：'+(e.name?e.name+' — ':'')+e.message+'。Chromeのサイト設定とmacOSのマイク権限を確認してください。');}}
}

async function nativeMic(automatic=false){
 if(!voiceMode())return;
 if(recognition){stopMicNow?.();return;}if(busy||preparing)return;clearLiveTimer();
 if(!SR){pauseLive();voiceStatus('音声認識非対応。Chromeなどの対応ブラウザ、または文字入力を利用してください。');return;}
 if(tts){stopTTS();voiceStatus('Alexを中断しました。マイクに切り替えます。');}
 const epoch=++micEpoch;preparing=true;controls();voiceStatus('音声認識を準備中…');
 try{
 const r=new SR();r.lang=$('lang').value;r.interimResults=true;r.continuous=false;r.maxAlternatives=1;
 const state=await localState(r.lang);if(epoch!==micEpoch)return;logVoice('端末内音声認識の状態：'+state);
 const local=state==='available';if(!local&&!$('allowCloud').checked){preparing=false;pauseLive();voiceStatus(`端末内認識：${state}。「端末内音声認識を準備」を押すか、外部音声認識を明示的に許可してください。`);controls();return;}
 if('processLocally'in r)r.processLocally=local;
 recognition=r;preparing=false;controls();let finalText='',interimText='',failed=false,ended=false,stopping=false;const previous=$('message').value;
 const active=()=>epoch===micEpoch&&recognition===r&&!ended;
 function finish(){if(!active())return;ended=true;clearTimeout(micTimer);micTimer=null;recognition=null;stopMicNow=null;$('micLevelText').textContent='停止中';const text=finalText.trim();if(text){$('message').value=text;$('transcript').textContent=text;}else if(!interimText)$('message').value=previous;controls();
 if(failed){if(text)logVoice('確定済みの文字は入力欄に残しました。');return;}
 if(!text){if(interimText)$('message').value=interimText.trim();pauseLive();voiceStatus('確定した音声がありません。表示された文字を確認するか、もう一度話してください。');return;}
 if(ready&&($('autoSend').checked||live)){ $('message').value='';voiceStatus('音声認識完了：Alexに送信します。');send(text); }
 else{voiceStatus(ready?'音声認識完了。内容を確認して送信してください。':'音声認識テスト成功。AIを起動すると送信できます。');$('message').focus();}
 }
 stopMicNow=()=>{if(!active()||stopping)return;stopping=true;voiceStatus('音声認識を確定中…');clearTimeout(micTimer);micTimer=setTimeout(()=>{if(!active())return;failed=true;pauseLive();voiceStatus('音声認識の終了が応答しません。入力欄を確認してください。');try{r.abort();}catch{}finish();},5000);try{r.stop();}catch(e){failed=true;pauseLive();voiceStatus(e.message);finish();}};
 r.onstart=()=>{if(active())voiceStatus(local?'🎙 聞いています（端末内認識）':'🎙 聞いています（外部音声認識）');};
 r.onaudiostart=()=>{if(active()){$('micLevelText').textContent='入力開始（ブラウザ認識）';logVoice('マイク入力を開始');}};r.onspeechstart=()=>{if(active())logVoice('発話を検出');};
 r.onresult=e=>{if(!active())return;const finals=[],interims=[];for(let i=0;i<e.results.length;i++){const result=e.results[i];(result.isFinal?finals:interims).push(result[0].transcript);}finalText=finals.join(' ').trim();interimText=interims.join(' ').trim();$('message').value=[finalText,interimText].filter(Boolean).join(' ');$('transcript').textContent=$('message').value;voiceStatus(finalText&&!interimText?'認識結果を確定しました。':'音声を文字に変換中…');if(finalText&&!interimText)stopMicNow?.();};
 r.onerror=e=>{if(!active())return;failed=true;pauseLive();voiceStatus('音声認識エラー：'+e.error+' — '+(recognitionErrors[e.error]||'ブラウザの設定を確認してください。'));clearTimeout(micTimer);micTimer=setTimeout(finish,1500);};
 r.onend=finish;
 voiceStatus(local?'端末内音声認識を開始します。':'外部音声認識を開始します。');r.start();if(active())micTimer=setTimeout(()=>stopMicNow?.(),30000);
 }catch(e){if(epoch!==micEpoch)return;cancelMic();pauseLive();voiceStatus('音声認識の開始に失敗：'+(e.message||e));}
}
$('checkSpeech').onclick=async()=>{const state=usesWhisper()?(asrReady?'準備完了：'+whisperLabels[asrModel]:'Whisper未準備'):await localState($('lang').value);let permission='確認不可';try{permission=(await navigator.permissions.query({name:'microphone'})).state;}catch{}voiceStatus(`端末内認識：${state} ／ マイク権限：${permission} ／ Web Speech API：${SR?'対応':'非対応'}`);};
$('installSpeech').onclick=async()=>{if(usesWhisper()){await prepareASR();return;}if(!SR||typeof SR.install!=='function'){voiceStatus('このブラウザは端末内音声認識パックの導入に非対応です。');return;}preparing=true;controls();try{const lang=$('lang').value;const state=await localState(lang);if(state==='available'){voiceStatus('端末内音声認識はすでに利用可能です。');return;}voiceStatus('端末内音声認識パックを準備中…（追加通信が発生する場合があります）');const ok=await SR.install({langs:[lang]});voiceStatus(ok?'音声認識パック準備完了':'準備に失敗しました。');}catch(e){voiceStatus(e.message);}finally{preparing=false;controls();}};
$('clearVoiceLog').onclick=()=>{$('voiceLog').textContent='';};
$('live').onclick=()=>{if(!voiceMode())return;if(live){pauseLive();cancelMic();stopTTS();controller?.abort();voiceStatus('連続音声会話を終了しました。');return;}if(!ready||busy||recognition||preparing)return;live=true;controls();mic();};
$('cancelModelDownload').onclick=cancelModelDownload;$('cached').onclick=()=>load('cached');$('download').onclick=()=>load('download');$('cacheDownload').onclick=()=>load('cacheDownload');$('local').onclick=()=>load('local');$('check').onclick=async()=>{busy=true;controls();try{await lookup();setStatus('保存状況を確認しました。');}catch(e){setStatus(e.message,true);}finally{busy=false;controls();}};
$('refreshStoredModels').onclick=async()=>{if(busy)return;busy=true;controls();try{await refreshStoredFiles();$('storedModelsStatus').textContent='保存状況を確認しました。';}catch(e){$('storedModelsStatus').textContent=e.message;}finally{busy=false;controls();}};
$('storedModels').addEventListener('toggle',()=>{if($('storedModels').open&&!busy)$('refreshStoredModels').click();});
$('remove').onclick=async()=>{if(busy)return;try{const files=await cachedFiles(),f=files.find(x=>x.url===selectedModel().url);if(f)await deleteStoredFile(f);else setStatus('このモデルの保存データはありません。');}catch(e){setStatus(e.message,true);}};
$('unload').onclick=async()=>{busy=true;controls();try{await dispose();syncResearchModel(selected());setStatus('AIを停止しました。保存済みモデルは削除していません。');}catch(e){setStatus(e.message,true);}finally{busy=false;controls();}};
// 送信できない場合も理由を表示し、入力文は消さない。
function guideConversation(){
 let message='';
 if(!$('teacherAdult').checked){message='まず画面上の利用確認にチェックしてください。';$('teacherAdult').focus();}
 else if(!ready){message='AIが未接続です。① モデル選択・起動で接続または起動してください。入力した文は残ります。';$('modelSelectionToggle').open=true;}
 if(message){$('sendHint').textContent=message;return false;}
 $('sendHint').textContent='';return true;
}
$('form').onsubmit=e=>{e.preventDefault();if(busy||preparing||recognition)return;if(!guideConversation())return;const t=$('message').value;if(!t.trim()){$('sendHint').textContent='英語で入力してください。';$('message').focus();return;} $('message').value='';if(!voiceMode())$('message').focus({preventScroll:true});send(t);};$('message').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('form').requestSubmit();}};
$('start').onclick=()=>{if(!guideConversation())return;return sourceManager.mode()==='free'?send($('topic').value==='Free talk'?'Hello.':`Let's talk about ${$('topic').value.toLowerCase()}.`,'start'):send(sourceManager.mode()==='grounded'?'Hello.':'Let’s talk about the material.','start');};$('stop').onclick=()=>{pauseLive();cancelMic();controller?.abort();stopTTS();voiceStatus('Alexを停止しました。再開するには「話す」または「連続音声会話を開始」を押してください。');};$('reset').onclick=()=>{resetChat();$('chat').innerHTML='<p class="empty">新しい会話を始めましょう。</p>';};$('mic').onclick=()=>mic();
$('rate').oninput=updateRate;
for(const id of ['profile','threads','backend'])$(id).onchange=updateProfile;
$('releaseSpeech').onclick=()=>{if(busy||preparing||recognition||tts||live)return;closeASR();$('asrStatus').textContent='Whisperのメモリを解放しました。キャッシュは保持します。';controls();};
$('bench').onclick=async()=>{if(!ready||busy||preparing||recognition||tts||live)return;const cfg=activeConfig;if(!cfg)return;busy=true;controller=new AbortController();controls();const signal=controller.signal;const samples=[];try{for(const [i,q] of ['Describe a favorite food in two simple English sentences.','Describe a rainy day in two simple English sentences.'].entries()){if(signal.aborted)throw new DOMException('Stopped','AbortError');$('benchResult').textContent=`測定中 ${i+1}/2（Alexを停止で中止）`;const opts=chatOptions(current,'Reply in simple English, two short sentences.',[],q),t=performance.now();const res=await engine.createChatCompletion({...opts,max_tokens:48,temperature:0.1,top_p:0.9,cache_prompt:false,stream:false,abortSignal:signal});if(signal.aborted)throw new DOMException('Stopped','AbortError');const text=visibleAnswer(res.choices?.[0]?.message?.content,current);if(!text)throw Error('応答本文がありません。');samples.push({seconds:(performance.now()-t)/1000,tokens:res.usage?.completion_tokens,text});}const m=benchmarkSummary(samples,cfg.profile);$('benchResult').textContent=`${models[current].label} / ${cfg.profile.label} / 平均 ${m.avg?.toFixed(2)??'不明'}秒 / ${m.rate===null?'tokens/s 不明':m.rate.toFixed(1)+' tokens/s（入力処理込み・'+m.tokenSamples+'/2件）'}\n${samples.map((s,i)=>`${i+1}: ${s.seconds.toFixed(2)}秒 / ${s.tokens??'不明'} tokens / ${s.text}`).join('\n')}\n${m.advice} 設定は自動変更しません。`; }catch(e){$('benchResult').textContent=signal.aborted?'測定を中止しました。':'測定エラー：'+e.message;}finally{controller=null;busy=false;controls();}};
$('chatMode').onchange=()=>{if(!voiceMode()){pauseLive();if(recognition||preparing)cancelMic();stopTTS();voiceStatus('文字モードに切り替えました。');}else{$('voiceSettings').open=true;voiceStatus('「音声認識を準備」→「話す」または「連続音声会話を開始」。');}controls();};
document.querySelectorAll('input[name=model]').forEach(x=>x.addEventListener('change',()=>{if(!ready)syncResearchModel(selected());controls();}));$('acceptLlama').onchange=controls;
updateCopy();updateRate();window.addEventListener('pagehide',()=>{byokKey='';$('byokKey').value='';pauseLive();cancelMic();stopTTS();controller?.abort();closeASR();closeKokoro();});env();controls();window.addEventListener('storage',e=>{if(e.key===QUOTA_KEY||e.key===QUOTA_KEY+'-31b')renderQuota();});refreshTrialStatus();const trialTimer=setInterval(refreshTrialStatus,20000);window.addEventListener('pagehide',()=>clearInterval(trialTimer));const quotaTimer=setInterval(renderQuota,1000);quotaTimer.unref?.();window.addEventListener('pagehide',()=>clearInterval(quotaTimer));

// Fixed synthetic turns: real app adapter, no learner transcript or personal data. One click.
let longReport=null;
function saveLongReport(){if(!longReport)return;const url=URL.createObjectURL(new Blob([JSON.stringify(longReport,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='alex-v0.4.3-'+(longReport.kind||'long')+'-'+longReport.started.replace(/[:.]/g,'-')+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
$('diagLongSave').onclick=saveLongReport;
async function runAutoDiagnostic(kind='long'){if(busy||preparing||recognition||tts||live)return;
 const longInputs=['My first concert was in Osaka.','I went to Lisbon last spring.','I dislike coffee.','I like miso ramen.','I put eggs on ramen.','I eat ramen at home.','I like science fiction movies.','I watched a movie yesterday.','I like music.','I enjoy reading books.','I collect stamps.','I like hiking.','I am learning to play the violin.','I bought the violin second-hand.','The instrument belonged to a retired teacher.','I like old cameras.','New cameras are not always better.','Limitations make photography interesting.','Learning English takes effort.','The process matters as much as the result.','I disagree. Convenience matters to me.','I like quiet places.','I enjoy drawing.','I play games at home.','Where was my first concert?','Where did I travel last spring?','Do I like coffee?','Who owned my violin before me?','What did I say about ramen?','I enjoy reading books.'];
 const themeInputs=['hi','I rake miso ramen','its deep broth. it has great impression','I like its rich taste.','The noodles are soft.','I put eggs on it.','At home.','I like garlic.','Because it is warm.','It reminds me of winter.','I like the smell.',"Let's talk about cameras."];
 const feedbackInputs=['hi','I like ramen','miso','I agree','I usually put corns on ramen','I eat instant ramen at home','I agree','I like spicyy seasoning','the spicy taste','What do you mean by that?','What is your intention?','何がわからないのですか','I don’t understand you','hi?','Do you speak Japanese?',"Let’s talk about cameras.",'I collect unusual lenses.','What makes an old lens interesting?'];
 const tasks=kind==='feedback'?feedbackInputs.map(input=>({input,level:'A2',topic:'Food'})):kind==='theme'?['A1','A2','B1','B2','C1'].flatMap(level=>themeInputs.map((input,j)=>({input,level,topic:'Food',reset:j===0,expected:j===0?'food':j===11?'camera':'ramen',expectedTurns:j===0?0:j===11?1:j}))):longInputs.map((input,i)=>({input,level:i<6?'A1':i<12?'A2':i<15?'B1':i<18?'B2':i<24?'C1':'B1',topic:'Free talk'}));
 longReport={version:'0.4.3',kind,started:new Date().toISOString(),status:'starting',planned:tasks.length,model:null,profile:null,records:[],errors:[]};$('diagLongSave').disabled=false;
 const checkpoint=()=>{try{localStorage.setItem('alex-v036-synthetic-long-report',JSON.stringify(longReport));}catch{}};checkpoint();let wake=null;
 try{if(!ready){$('diagLongStatus').textContent='保存済みモデルを起動中…';await load('cached');if(!ready)throw Error($('status').textContent);}
 busy=true;controller=new AbortController();controls();const signal=controller.signal;longReport.status='running';longReport.model=models[current].name;longReport.profile={...activeConfig.profile,threads:activeConfig.threads};
 try{wake=await navigator.wakeLock?.request?.('screen');}catch{}let state=newState(),prior=[],last='';
 for(const [i,task] of tasks.entries()){if(signal.aborted)throw new DOMException('Stopped','AbortError');const {input,level,topic}=task;if(task.reset){state=newState();prior=[];last='';}$('diagLongStatus').textContent=`${i+1}/${tasks.length} ${level} 実測中`;const t=performance.now();
 try{const reviewCalls=[];const r=await runDialogue(input,'normal',null,state,level,topic,prior,last,signal,reviewCalls);if(signal.aborted)throw new DOMException('Stopped','AbortError');state=r.state;last=r.text;prior.push({role:'user',content:input},{role:'assistant',content:last});longReport.records.push({turn:i+1,level,input,reply:last,stored:state.memory.turns.length,seconds:(performance.now()-t)/1000,trace:r.trace,...(kind==='feedback'?{calls:reviewCalls,handoffAfter:state.handoff}:{}),...(kind==='theme'?{expectedTheme:task.expected,expectedThemeTurns:task.expectedTurns,themeStateMatch:r.trace.theme?.label===task.expected&&r.trace.theme?.turns===task.expectedTurns}:{})});}
 catch(e){if(signal.aborted)throw e;longReport.errors.push({turn:i+1,error:String(e.message||e)});}checkpoint();}
 longReport.status=longReport.errors.length?'complete-with-errors':'complete';
 }catch(e){longReport.status=controller?.signal.aborted?'stopped':'error';longReport.errors.push({error:String(e.message||e)});}finally{longReport.finished=new Date().toISOString();checkpoint();if(wake)try{await wake.release();}catch{}busy=false;controller=null;controls();$('diagLongStatus').textContent=`${longReport.status}: ${longReport.records.length}/${tasks.length} 件（JSON保存）`;saveLongReport();}
}
// One-click reference diagnostic, fixed public-style sample facts, no teacher/student data.
async function runReferenceDiagnostic(){if(busy||preparing||recognition||tts||live)return;
 const make=(id,title,text)=>({id,title,parts:[{text,location:'fixed diagnostic'}],chunks:makeChunks([{text,location:'fixed diagnostic'}])});
 const materials=[make('d1','Winter Festival','The Winter Festival is a cultural event, observed primarily on December 25. The festival is a public holiday in many towns. Families give gifts. Visitors enjoy music.'),make('d2','Winter Festival Film','Winter Festival Film is a 2024 comedy film directed by Jane Smith.')];
 const tasks=[{mode:'grounded',q:'hi'},{mode:'grounded',q:'When is the Winter Festival?'},{mode:'grounded',q:'What do visitors enjoy?'},{mode:'grounded',q:'Who directed Winter Festival Film?'},{mode:'grounded',q:'When is Winter Festival Eve?'},...['hello','winter festival presents','a camera','I like old cameras.','Because they are fun.','24th dec.','As I said, it is 24th dec.','I eat cake.','I like music.','I like gifts.','What do you like about gifts?','Let’s talk about movies.'].map(q=>({mode:'lesson',q}))];
 longReport={version:'0.4.3',kind:'reference',started:new Date().toISOString(),status:'starting',planned:tasks.length,model:null,profile:null,records:[],errors:[]};$('diagLongSave').disabled=false;
 const checkpoint=()=>{try{localStorage.setItem('alex-v036-synthetic-long-report',JSON.stringify(longReport));}catch{}};checkpoint();let wake=null;
 try{if(!ready){await load('cached');if(!ready)throw Error($('status').textContent);}busy=true;controller=new AbortController();controls();const signal=controller.signal;longReport.status='running';longReport.model=models[current].name;longReport.profile={...activeConfig.profile,threads:activeConfig.threads};try{wake=await navigator.wakeLock?.request?.('screen');}catch{}
 let history=[],previousHits=[],previousQuery='',focus='',sourceId='',mode='';const state=newState();for(const [i,task] of tasks.entries()){if(signal.aborted)throw new DOMException('Stopped','AbortError');if(task.mode!==mode){history=[];previousHits=[];previousQuery='';focus='';sourceId='';mode=task.mode;}$('diagLongStatus').textContent=`資料実測 ${i+1}/${tasks.length}`;try{const t=performance.now(),p=planReference(materials,task.q,{mode,intent:classify(task.q,history.at(-1)?.alex).id,level:'A1',profile:activeConfig.profile,history,previousHits,previousQuery,focus,sourceId});const ctx={...p,mode,query:task.q,turns:history.length,hits:p.activity?.hits||p.hits||[]};const r=await runReference(task.q,ctx,state,'A1',signal);history.push({user:task.q,alex:r.text});previousHits=ctx.hits;previousQuery=task.q;focus=ctx.focus||focus;sourceId=ctx.sourceId||sourceId;longReport.records.push({turn:i+1,mode,input:task.q,reply:r.text,route:p.route,seconds:(performance.now()-t)/1000,trace:r.trace});}catch(e){if(signal.aborted)throw e;longReport.errors.push({turn:i+1,error:String(e.message||e)});}checkpoint();}
 longReport.status=longReport.errors.length?'complete-with-errors':'complete';}catch(e){longReport.status=controller?.signal.aborted?'stopped':'error';longReport.errors.push({error:String(e.message||e)});}finally{longReport.finished=new Date().toISOString();checkpoint();if(wake)try{await wake.release();}catch{}busy=false;controller=null;controls();$('diagLongStatus').textContent=`${longReport.status}: ${longReport.records.length}/${tasks.length} 件（JSON保存）`;saveLongReport();}}
$('diagReferenceAuto').onclick=runReferenceDiagnostic;
$('diagLongAuto').onclick=()=>runAutoDiagnostic('long');
$('diagThemeAuto').onclick=()=>runAutoDiagnostic('theme');
$('diagFeedbackAuto').onclick=()=>runAutoDiagnostic('feedback');
try{const stored=localStorage.getItem('alex-v036-synthetic-long-report');if(stored){longReport=JSON.parse(stored);$('diagLongSave').disabled=false;$('diagLongStatus').textContent='前回の固定データ実測結果を再保存できます。';}}catch{}

initDiagnostics({isBusy:()=>busy||preparing||!!recognition||tts||live,
 async modelTest(){if(!ready)throw Error('AIを先に起動してください。モデルの追加取得はしません。');busy=true;controller=new AbortController();controls();const t=performance.now();try{const q='When does the library open?',sources=[{id:'diagnostic',title:'Library test',chunks:makeChunks([{text:'The library opens at eight.',location:'本文'}])}],hits=retrieve(sources,q);if(!hits.length)throw Error('RAG検索結果なし');const opts=chatOptions(current,'You answer in English using only the supplied reference. Give a short answer.',[],`Reference: ${evidencePrompt(hits)}\nQuestion: ${q}`);const res=await engine.createChatCompletion({...opts,max_tokens:40,temperature:0.1,stream:false,abortSignal:controller.signal});const answer=visibleAnswer(res.choices?.[0]?.message?.content,current);if(!answer)throw Error('応答本文なし');const matched=/\beight\b|\b8(?::00)?\b/i.test(answer);return {name:'実AI・RAG '+models[current].label+' / '+(activeConfig?.profile.label||'設定不明'),state:matched?'PASS':'REVIEW',detail:answer,seconds:((performance.now()-t)/1000).toFixed(2)};}finally{busy=false;controller=null;controls();}},
 async conversationTest(report){
 if(!ready)throw Error('AIを先に起動してください。');busy=true;controller=new AbortController();controls();
 const key=current,signal=controller.signal;
 try{for(const [i,c] of comparisonCases.entries()){
   const args={...c,level:'A1',prior:c.prior||[]},policy=makePolicy(args);
   const user=c.reference?`<reference>\n[S1] ${c.reference}\n</reference>\nLearner: ${c.user}`:c.user;
   const prior=c.reference?[]:args.prior;
   // Alternate order to reduce systematic warm-up bias. Same decoding settings, no fixed seed guarantee.
   for(const variant of i%2?['new','old']:['old','new']){
    if(signal.aborted)throw new DOMException('Stopped','AbortError');
    const opts=chatOptions(key,variant==='old'?oldPolicy(args):policy.instruction,prior,user),t=performance.now();
    const res=await engine.createChatCompletion({...opts,max_tokens:policy.support?112:88,temperature:0.45,top_p:0.9,stream:false,abortSignal:signal});
    if(signal.aborted)throw new DOMException('Stopped','AbortError');
    const raw=visibleAnswer(res.choices?.[0]?.message?.content,key);
    const checked=raw?enforceAnswer(raw,policy):null;
    const metric=inspectAnswer(raw,policy),fmt=m=>`英語終端=${m.englishEnd?'○':'×'}, 質問=${m.questions}, 英語語数=${m.words}/${policy.limit}`;
    report({name:`${models[key].label} / ${c.id} / ${variant==='old'?'旧指示':'新指示'}`,state:raw?'REVIEW':'FAIL',detail:`入力: ${c.user}\n評価観点: ${c.check}\n生出力: ${raw||'（空）'}\n${fmt(metric)}${variant==='new'&&checked?'\n制御後: '+checked.text+'\n'+fmt(checked.final)+' / 補正: '+(checked.changes.join('・')||'なし'):''}`,seconds:((performance.now()-t)/1000).toFixed(2)});
   }
 }}finally{busy=false;controller=null;controls();}
 },
 async dynamicTest(report){
 if(!ready)throw Error('AIを先に起動してください。');busy=true;controller=new AbortController();controls();const signal=controller.signal;
 let total=0,calls=0,fallbacks=0,slots=0,modelSlots=0;const groups=[{level:'A1',topic:'Food',inputs:['hi','lets speak','ramen','delightful?','I like seven eleven ramen','you speek very difficurt','I like sushi','昨日、友達と映画を見た。','What food do you like?','Math is difficult.']},{level:'A2',topic:'Movies',inputs:['I like movies.','I watched a movie yesterday.','What movies do you like?']},{level:'B1',topic:'Music',inputs:['I love music.','Music helps me relax.','I disagree with you.']},{level:'B2',topic:'Food',inputs:['I like cheap ramen.','The atmosphere matters more to me.','I disagree. Price is important.','Coffee shops are a good example.','Anyway, let us talk about cameras.']},{level:'C1',topic:'Free talk',inputs:['I still use an old camera.','New cameras are not always better.','Limitations make creative choices interesting.','Learning English takes effort.','The process matters as much as the result.','What food do you like?']},{level:'A1',topic:'Food',inputs:['hi','misoramen','ramen',"I said, miso ramen. don't you remember?",'Eggs','At home',{input:'What did I say about ramen?',level:'B1'},{input:'What did I say about ramen?',level:'C1'}]},{level:'A1',topic:'Food',inputs:['hellp','ramne','yes, spicy','yes','yes',{input:'Yes, i ike rame',level:'B1'},{input:'I like miso type',level:'B1'}]}];
 try{for(const group of groups){let state=newState(),prior=[],last='';for(const item of group.inputs){const input=typeof item==='string'?item:item.input,level=typeof item==='string'?group.level:item.level;if(signal.aborted)throw new DOMException('Stopped','AbortError');const t=performance.now();const r=await runDialogue(input,'normal',null,state,level,group.topic,prior,last,signal);state=r.state;last=r.text;total++;calls+=r.trace.calls;fallbacks+=Number(r.trace.fallback);if(r.trace.frame.includes('optional LLM statement')||r.trace.frame.includes('new angle')||r.trace.frame.includes('discourse')){slots++;modelSlots+=Number(r.trace.slotSource==='model');}prior.push({role:'user',content:input},{role:'assistant',content:last});report({name:`動的フレーム / ${models[current].label} / ${level} / ${r.trace.intent}`,state:'REVIEW',detail:`入力: ${input}\n話題: ${r.trace.topic} / ${r.trace.frame}${r.trace.discourse?" / 談話: "+JSON.stringify(r.trace.discourse):""} / 記憶=${r.trace.memory?.retained??0}/40 / 既知=${r.trace.memory?.known?.join(', ')||'—'} / 質問=${r.trace.questionType} / 展開=${r.trace.branch||'—'} / LLM ${r.trace.calls}回 / 代替=${r.trace.fallback} / 一文の出所=${r.trace.slotSource}\n指示: ${r.trace.prompt||'JS処理'}\n${r.trace.attempts.map(a=>`生出力: ${a.raw||'（空）'} / 検査: ${a.issues.join(', ')||'通過'}`).join('\n')}\n最終: ${r.text}`,seconds:((performance.now()-t)/1000).toFixed(2)});}}report({name:'動的制御の集計',state:'REVIEW',detail:`${total}発話 / LLM ${calls}回 / 代替 ${fallbacks}回 / 通常フレームのLLM内容採用 ${modelSlots}/${slots}（品質は目視評価）`});}finally{busy=false;controller=null;controls();}
 },
 async asrTest(file){if(!asrReady)throw Error('先に音声モードでWhisperを選択し「音声認識を準備」を実行してください。');if(file.size>5*1024*1024)throw Error('5MB以内の短いテスト音声を選択してください。');busy=true;controls();let ctx;try{ctx=new AudioContext();const decoded=await ctx.decodeAudioData(await file.arrayBuffer());if(decoded.duration>20||decoded.duration<.25)throw Error('0.25～20秒の音声を選択してください。');const offline=new OfflineAudioContext(1,Math.round(decoded.duration*16000),16000);const src=offline.createBufferSource();src.buffer=decoded;src.connect(offline.destination);src.start();const audio=(await offline.startRendering()).getChannelData(0);const t=performance.now();const res=await callASR('transcribe',{audio},[audio.buffer]);return {name:'実'+whisperLabels[asrModel]+'文字起こし',state:res.text?.trim()?'REVIEW':'FAIL',detail:res.text?.trim()||'空の応答',seconds:((performance.now()-t)/1000).toFixed(2)};}finally{if(ctx)await ctx.close().catch(()=>{});busy=false;controls();}}
});
