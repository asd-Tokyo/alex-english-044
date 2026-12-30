const $=id=>document.getElementById(id);
for(const action of ['status','start','stop'])$(action).onclick=async()=>{
 const code=$('code').value.trim();if(!code){$('info').textContent='管理コードを入力してください。';return;}
 for(const id of ['status','start','stop'])$(id).disabled=true;
 try{const res=await fetch('https://alex-api-route-probe.me-super2006.workers.dev/trial/admin/'+action,{method:'POST',headers:{Authorization:'Bearer '+code,'Content-Type':'application/json'},body:'{}',cache:'no-store',credentials:'omit'});const data=await res.json();$('info').textContent=res.ok?(data.stopped?'停止中':'運用中')+' / 残り '+data.remaining+' / 180回（日） / 直近60秒 '+data.usedLast60+' / 20回':('管理接続エラー '+res.status);}
 catch{$('info').textContent='接続に失敗しました。';}finally{for(const id of ['status','start','stop'])$(id).disabled=false;}
};
