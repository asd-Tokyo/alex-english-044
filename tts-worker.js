// 読み上げだけを担当するワーカー。会話テキストから端末内で波形を生成します。
// モデルの準備はユーザーがKokoroを選んだ場合だけ。APIキーや外部推論は不要です。
let engine;
self.onmessage=async({data:m})=>{
 try{
  if(m.type==='prepare'){
   if(!engine){
    const {KokoroTTS}=await import('https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm');
    engine=await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX',{
     dtype:'q8',device:'wasm',progress_callback:p=>self.postMessage({type:'progress',id:m.id,file:p.file,progress:p.progress,status:p.status})
    });
   }
   self.postMessage({type:'done',id:m.id});
  }else if(m.type==='generate'){
   if(!engine)throw Error('Kokoroを先に準備してください。');
   const result=await engine.generate(m.text,{voice:m.voice,speed:m.speed});
   const audio=Float32Array.from(result.audio);
   if(!audio.length||!audio.every(Number.isFinite))throw Error('音声生成結果が空または無効です。');
   self.postMessage({type:'done',id:m.id,audio,rate:result.sampling_rate},[audio.buffer]);
  }
 }catch(e){self.postMessage({type:'error',id:m.id,message:e.message||String(e)});}
};
