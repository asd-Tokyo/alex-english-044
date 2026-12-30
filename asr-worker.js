// Whisperのモデルを選択して端末内で認識する。録音データを外部には送信しない。
const MODELS={auto:"onnx-community/whisper-tiny",tinyEn:"onnx-community/whisper-tiny.en",baseEn:"onnx-community/whisper-base.en"};
let pipe, activeModel;
self.onmessage=async ({data:m})=>{
 try{
  if(m.type==='prepare'){
   if(!MODELS[m.model||'auto'])throw Error('Unknown ASR model');
   if(!pipe){
    activeModel=m.model||'auto';
    const {pipeline,env}=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1');
    env.allowLocalModels=false;env.useBrowserCache=true;
    env.backends.onnx.wasm.numThreads=self.crossOriginIsolated?Math.min(4,self.navigator.hardwareConcurrency||1):1;
    pipe=await pipeline('automatic-speech-recognition',MODELS[activeModel],{device:'wasm',dtype:'q8',progress_callback:p=>self.postMessage({type:'progress',id:m.id,file:p.file,status:p.status,progress:p.progress,loaded:p.loaded,total:p.total})});
   }
   self.postMessage({type:'done',id:m.id});
  }else if(m.type==='transcribe'){
   if(!pipe)throw Error('Whisper is not initialized');
   // Omit language: Whisper detects the spoken language; transcribe, never translate.
   const result=await pipe(m.audio,{...(activeModel==='auto'?{task:'transcribe'}:{}),return_timestamps:false,max_new_tokens:96});
   self.postMessage({type:'done',id:m.id,text:result.text||''});
  }
 }catch(e){self.postMessage({type:'error',id:m.id,message:e.message||String(e)});}
};
