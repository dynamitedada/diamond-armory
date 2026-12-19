// A sound cue is never a bat/contact event by itself. This module sends nothing out.
function percentile(xs,f){const ys=[...xs].sort((a,b)=>a-b);return ys[Math.floor((ys.length-1)*f)]??0;}
function bands(x,fs,hz){
 const size=Math.round(fs*.005), n=Math.floor(x.length/size), amp=new Float64Array(n);
 const a=Math.exp(-2*Math.PI*hz/fs); let p=0,q=0;
 for(let i=0;i<n;i++){
  let energy=0;
  for(let j=0;j<size;j++){
   const v=x[i*size+j];p=(1-a)*v+a*p;const first=v-p;
   q=(1-a)*first+a*q;const high=first-q;energy+=high*high;
  }
  amp[i]=Math.sqrt(energy/size);
 }
 const floor=percentile(amp,.35), scores=new Float64Array(n);
 for(let i=20;i<n-20;i++){
  const near=amp.slice(Math.max(0,i-34),Math.min(n,i+35));
  scores[i]=amp[i]/(floor+percentile(near,.5)+.0001);
 }
 return {amp,scores,step:size/fs};
}
export function findSharpSound(pcm,rate){
 if(!pcm||!Number.isFinite(rate)||rate<16000||pcm.length<rate*.6||pcm.length>rate*61)return null;
 const lo=bands(pcm,rate,2200), hi=bands(pcm,rate,4100), peaks=[];
 for(let i=32;i<hi.scores.length-32;i++){
   if(hi.scores[i]<hi.scores[i-1]||hi.scores[i]<=hi.scores[i+1]||hi.amp[i]<.004)continue;
   const s=Math.sqrt(hi.scores[i]*lo.scores[i]);peaks.push({i,s});
 }
 peaks.sort((a,b)=>b.s-a.s);
 const winner=peaks[0];if(!winner||winner.s<8)return null;
 const rival=peaks.find(r=>Math.abs(r.i-winner.i)*hi.step>.12);
 if(rival&&winner.s<2.6*rival.s)return null;
 return {t:Number((winner.i*hi.step).toFixed(3)),type:'audio_cue',label:'Sharp sound cue (audio clock)',certainty:'candidate',
 detail:'An isolated sound spike, not a verified bat contact or throw. Audio and video may be offset.'};
}
export async function inspectClipSound(file,signal){
 const AudioCtx=globalThis.AudioContext||globalThis.webkitAudioContext;
 if(!AudioCtx||!file||file.size>45_000_000||signal?.aborted)return null;
 let audio,timer;
 try{
   audio=new AudioCtx({sampleRate:24000});
   const data=await file.arrayBuffer();
   if(signal?.aborted)return null;
   const decoded=await Promise.race([audio.decodeAudioData(data),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Audio decode timeout')),2500);})]);
   if(signal?.aborted||decoded.duration>60.1)return null;
   return findSharpSound(decoded.getChannelData(0),decoded.sampleRate);
 }catch{return null;}finally{clearTimeout(timer);try{void audio?.close().catch(()=>{});}catch{}}
}
