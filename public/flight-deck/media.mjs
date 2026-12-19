// Browser-native frame traversal and export. No media is transmitted.
export const MAX_SECONDS = 60;
export const MAX_BYTES = 150_000_000;
export const MAX_SOURCE_PIXELS = 4096 * 2304;
const SYNTH_DURATION = 2.9;
const abortReason = () => new DOMException('Canceled', 'AbortError');
const pending = signal => { if (signal?.aborted) throw abortReason(); };
const errText = video => video.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
  ? 'This browser cannot decode that video. Try an H.264 MP4.'
  : 'The video could not be read. Try the original clip or an H.264 MP4.';

export const formatClock = t => {
  const cs = Math.max(0, Math.round((Number.isFinite(t) ? t : 0) * 100));
  return String(Math.floor(cs / 6000)).padStart(2, '0') + ':' +
    String(Math.floor(cs / 100) % 60).padStart(2, '0') + '.' + String(cs % 100).padStart(2, '0');
};

export function fitDimensions(w, h, maxSide, maxPixels=Infinity) {
  if (![w,h,maxSide].every(x=>Number.isFinite(x)&&x>0) || !(maxPixels>0)) throw Error('Invalid frame size.');
  const s=Math.min(1,maxSide/Math.max(w,h),Math.sqrt(maxPixels/(w*h)));
  return {width:Math.max(2,Math.floor(w*s/2)*2),height:Math.max(2,Math.floor(h*s/2)*2)};
}

export function validClip(file) {
  if (!file) return 'Choose a video first.';
  if (!/\.(mp4|mov|m4v|webm)$/i.test(file.name)) return 'Choose an MP4, MOV, M4V or WebM clip.';
  if (!(file.size>0&&file.size<=MAX_BYTES)) return 'Choose a nonempty video no larger than 150 MB.';
  return null;
}

function waitMedia(video, event, signal, timeout=15000) {
  pending(signal);
  return new Promise((resolve,reject)=>{
    const done=()=>end(), fail=()=>end(Error(errText(video))), stop=()=>end(abortReason());
    const timer=setTimeout(()=>end(Error('Video playback did not respond in time.')),timeout);
    function end(error){
      clearTimeout(timer);
      video.removeEventListener(event,done);video.removeEventListener('error',fail);
      signal?.removeEventListener('abort',stop);
      error?reject(error):resolve();
    }
    video.addEventListener(event,done,{once:true});video.addEventListener('error',fail,{once:true});
    signal?.addEventListener('abort',stop,{once:true});
  });
}

export async function loadMetadata(video,signal) {
  pending(signal);
  if (video.error) throw Error(errText(video));
  if (video.readyState < 1) await waitMedia(video,'loadedmetadata',signal);
  if (!Number.isFinite(video.duration)) {
    // Some local WebM recorder files have no duration header. Seek once to ask
    // the decoder to inspect the end. There is no network operation.
    try {
      const done=waitMedia(video,'seeked',signal,3500);
      video.currentTime=MAX_SECONDS+5;
      await done;
      if(Number.isFinite(video.duration))await seekZero(video,signal);
    } catch(e) { if(e.name==='AbortError')throw e; }
  }
  const {videoWidth:width,videoHeight:height,duration}=video;
  if(!Number.isFinite(duration)||duration<.25||duration>MAX_SECONDS+.005)throw Error('Use a clip between 0.25 and 60 seconds.');
  if(!(width>=16&&height>=16&&width*height<=MAX_SOURCE_PIXELS))throw Error('This clip is too large to process in a browser. Try a 1080p copy.');
  pending(signal);
  return {width,height,duration};
}

export async function seekZero(video,signal) {
  pending(signal);video.pause();
  if(video.readyState<2)await waitMedia(video,'loadeddata',signal,12000);
  if(video.currentTime>.001||video.ended||video.seeking) {
    const seek=waitMedia(video,'seeked',signal,12000);video.currentTime=0;await seek;
  }
  pending(signal);
}

export function frameAPIAvailable(video) {
  return typeof video?.requestVideoFrameCallback==='function' &&
    typeof video?.cancelVideoFrameCallback==='function';
}

export function playFrames(video,{signal,frame,onProgress=()=>{},timeout}={}) {
  pending(signal);
  if(!frameAPIAvailable(video))throw Error('Frame timing is unavailable here. Open this page in a current desktop browser.');
  const duration=video.duration;
  return new Promise((resolve,reject)=>{
    let handle=0,last=-1,presented=null,sampled=0,skipped=0,settled=false,start=performance.now(),reportedAt=0;
    const timer=setTimeout(()=>finish(Error('Playback stalled. Try a shorter clip and keep this tab visible.')),timeout??Math.max(20000,(duration*1.8+12)*1000));
    const fail=()=>finish(Error(errText(video)));
    const stop=()=>finish(abortReason());
    const ended=()=>finish();
    const hidden=()=>{if(document.hidden)finish(Error('This tab was hidden during processing. Keep it in view and try again.'));};
    function finish(error){
      if(settled)return;settled=true;clearTimeout(timer);
      if(handle)video.cancelVideoFrameCallback(handle);
      video.removeEventListener('ended',ended);video.removeEventListener('error',fail);
      signal?.removeEventListener('abort',stop);document.removeEventListener('visibilitychange',hidden);
      video.pause();
      if(error)reject(error);
      else resolve({sampled,skipped,last,elapsed:(performance.now()-start)/1000});
    }
    function visit(now,meta){
      if(settled)return;
      try{
        const t=meta.mediaTime;
        if(Number.isFinite(t)&&t>last+1e-6){
          // A compositor count jump is evidence of omitted callbacks, not a
          // source timestamp or proof about what was in those frames.
          const k=Number.isSafeInteger(meta.presentedFrames)&&meta.presentedFrames>0?meta.presentedFrames:null;
          const omittedBefore=k!==null&&presented!==null?Math.max(0,k-presented-1):0;
          skipped+=omittedBefore;
          presented=k;last=t;sampled++;frame(t,meta,omittedBefore);
          if(now-reportedAt>125){reportedAt=now;onProgress(Math.min(.995,t/duration));}
        }
        handle=video.requestVideoFrameCallback(visit);
      }catch(e){finish(e);}
    }
    signal?.addEventListener('abort',stop,{once:true});
    document.addEventListener('visibilitychange',hidden);
    video.addEventListener('ended',ended,{once:true});video.addEventListener('error',fail,{once:true});
    if(document.hidden){hidden();return;}
    handle=video.requestVideoFrameCallback(visit);
    start=performance.now();
    video.play().catch(()=>finish(Error('The browser blocked playback. Keep this tab active and click again.')));
  });
}

export async function analyzeVideo({video,mode,signal,onProgress,createBallTracker}) {
  const src=await loadMetadata(video,signal);
  await seekZero(video,signal);
  const size=fitDimensions(src.width,src.height,640,640*384);
  const canvas=document.createElement('canvas');Object.assign(canvas,size);
  const ctx=canvas.getContext('2d',{willReadFrequently:true,alpha:false});
  if(!ctx)throw Error('This browser could not allocate a video frame buffer.');
  const tracker=createBallTracker({...size,mode});
  const scan=await playFrames(video,{signal,onProgress,frame:(t,_,omittedBefore)=>{
    ctx.drawImage(video,0,0,size.width,size.height);
    tracker.addFrame(ctx.getImageData(0,0,size.width,size.height).data,t,{omittedBefore});
  }});
  pending(signal);
  if(scan.sampled<6)throw Error('Too few distinct frames reached the analyzer.');
  if(scan.skipped>Math.max(8,scan.sampled*.18))throw Error('The browser dropped too many frames for a reliable review. Try a shorter or smaller clip.');
  return {result:tracker.finish(),scan,source:src};
}

const RECIPES = [
  {ext:'mp4',type:'video/mp4;codecs=avc1.42001f,mp4a.40.2',audio:true},
  {ext:'mp4',type:'video/mp4;codecs=avc1.42001f',audio:false},
  {ext:'mp4',type:'video/mp4',audio:null},
  {ext:'webm',type:'video/webm;codecs=vp8,opus',audio:true},
  {ext:'webm',type:'video/webm;codecs=vp8',audio:false},
  {ext:'webm',type:'video/webm',audio:null}
];

function newRecorder(stream, audio, bitrate=5_000_000) {
  if(typeof MediaRecorder!=='function')throw Error('Video export is not supported in this browser.');
  for(const r of RECIPES) {
    if(r.audio!==null&&r.audio!==audio)continue;
    if(typeof MediaRecorder.isTypeSupported==='function'&&!MediaRecorder.isTypeSupported(r.type))continue;
    try{return {rec:new MediaRecorder(stream,{mimeType:r.type,videoBitsPerSecond:bitrate,audioBitsPerSecond:128_000}),fallback:r};}
    catch{}
  }
  throw Error('This browser has no available MP4 or WebM recorder.');
}

function recording(rec,signal,maxBytes=170_000_000){
  let chunks=[],bytes=0,fault=null;
  // Resolve (not reject) on event completion until read(), so an early recorder
  // error cannot create an unhandled promise rejection while video is playing.
  const done=new Promise(resolve=>{
    rec.addEventListener('dataavailable',e=>{
      if(e.data.size>0){
        bytes+=e.data.size;
        if(bytes>maxBytes){fault=Error('The export exceeded the browser memory limit. Use a shorter clip.');chunks=[];if(rec.state!=='inactive')rec.stop();}
        else if(!fault)chunks.push(e.data);
      }
    });
    rec.addEventListener('error',e=>{fault=e.error||Error('The encoder stopped unexpectedly.');resolve(false);},{once:true});
    rec.addEventListener('stop',()=>resolve(true),{once:true});
  });
  const stop=()=>{ if(rec.state!=='inactive')rec.stop(); };
  signal?.addEventListener('abort',stop,{once:true});
  return {
    finish:async()=>{
      stop();
      let timer;
      try {
        await Promise.race([done,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('The encoder did not finish. Retry the export.')),8000);})]);
        pending(signal);
        if(fault)throw fault;
        if(bytes<300)throw Error('No usable video was produced.');
        const mime=(chunks[0]?.type||rec.mimeType||'').split(';')[0].toLowerCase();
        if(!['video/mp4','video/webm'].includes(mime))throw Error('The encoder returned an unsupported format.');
        return new Blob(chunks,{type:mime});
      }finally{clearTimeout(timer);chunks=[];signal?.removeEventListener('abort',stop);}
    },
    cleanup:()=>{stop();chunks=[];signal?.removeEventListener('abort',stop);}
  };
}

export function canRecord(){
  return typeof document!=='undefined'&&typeof MediaRecorder==='function'&&
    typeof HTMLCanvasElement.prototype.captureStream==='function';
}

function captureAudio(video,include) {
  if(!include)return [];
  const fn=video.captureStream||video.mozCaptureStream;
  if(typeof fn!=='function')return [];
  try {
    const captured=fn.call(video);
    captured.getVideoTracks().forEach(t=>t.stop());
    return captured.getAudioTracks().filter(t=>t.readyState==='live');
  }catch{return [];}
}

function cleanTrack(points) {
  return Array.isArray(points)?points.filter(p=>Number.isFinite(p.t)&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1&&(p.support==='observed'||p.support==='predicted')).sort((a,b)=>a.t-b.t):[];
}

export function makeOverlay(result) {
  const candidate=result?.status==='candidate';
  const points=candidate?cleanTrack(result.observations):[];
  const norm=p=>p&&Number.isFinite(p.t)&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1;
  const segments=candidate&&Array.isArray(result.segments)?result.segments.filter(s=>norm(s.from)&&norm(s.to)&&s.to.t>s.from.t&&(s.support==='observed'||s.support==='predicted')).sort((a,b)=>a.to.t-b.to.t):[];
  return {points,segments,candidate};
}

export function relevantOverlay(plan,t,history=.85,tolerance=.009) {
  // No segment with a future observation or stale current marker can paint.
  if(!plan?.candidate||!Number.isFinite(t))return {segments:[],point:null};
  const segments=plan.segments.filter(s=>s.to.t<=t+1e-6&&s.to.t>=t-history);
  let point=null;
  for(const p of plan.points){
    if(p.t>t+1e-6)break;
    if(t-p.t<=tolerance&&(!point||p.t>point.t))point=p;
  }
  return {segments,point};
}

export function drawOverlay(ctx,plan,t,w,h,{label=true}={}) {
  const {segments,point}=relevantOverlay(plan,t);
  const unit=Math.max(.7,Math.min(2.3,w/760));
  ctx.save();ctx.lineCap='round';ctx.lineJoin='round';
  for(const s of segments){
    const xy=[s.from.x*w,s.from.y*h,s.to.x*w,s.to.y*h];
    ctx.globalAlpha=Math.max(.33,1-(t-s.to.t)/1.34);
    ctx.lineWidth=(s.support==='predicted'?2.05:2.7)*unit;
    ctx.setLineDash(s.support==='predicted'?[5*unit,4*unit]:[]);
    ctx.strokeStyle=s.support==='predicted'?'#ffe0a0':'#ffcc64';
    ctx.beginPath();ctx.moveTo(xy[0],xy[1]);ctx.lineTo(xy[2],xy[3]);ctx.stroke();
  }
  ctx.globalAlpha=1;ctx.setLineDash([]);
  if(point){
    const x=point.x*w,y=point.y*h;
    ctx.lineWidth=1.2*unit;
    if(point.support==='observed'){
      ctx.fillStyle='#fff0bd';ctx.strokeStyle='#17150a';
      ctx.beginPath();ctx.arc(x,y,3.25*unit,0,2*Math.PI);ctx.fill();ctx.stroke();
    }else{
      ctx.strokeStyle='#ffe0a0';ctx.setLineDash([2*unit,2*unit]);
      ctx.beginPath();ctx.arc(x,y,4*unit,0,2*Math.PI);ctx.stroke();ctx.setLineDash([]);
    }
  }
  if(label&&plan?.candidate){
    const fontSize=Math.round(10*unit+3);
    ctx.font='600 '+fontSize+'px monospace';
    ctx.textBaseline='middle';
    const s='CANDIDATE TRACK  /  DASHED = ESTIMATED';
    const width=Math.min(w-18,ctx.measureText(s).width+17*unit);
    ctx.fillStyle='rgba(15,18,11,.82)';ctx.fillRect(9,9,width,22*unit+5);
    ctx.fillStyle='#f6e8bb';ctx.fillText(s,9+8*unit,11+11*unit,width-13*unit);
  }
  ctx.restore();
}

async function verifyBlob(blob,expected,signal) {
  const objectUrl=URL.createObjectURL(blob);
  const probe=document.createElement('video');probe.muted=true;probe.playsInline=true;probe.preload='auto';
  try {
    probe.src=objectUrl;probe.load();
    if(probe.readyState<2)await waitMedia(probe,'loadeddata',signal,12000);
    if(probe.videoWidth!==expected.width||probe.videoHeight!==expected.height)throw Error('The output did not preserve the expected frame size.');
    const d=probe.duration,known=Number.isFinite(d)&&d>0;
    if(known&&Math.abs(d-expected.duration)>Math.max(.65,expected.duration*.055))throw Error('The export length did not match the clip. Try again with the tab visible.');
    pending(signal);
    return {duration:known?d:null};
  }finally{probe.removeAttribute('src');probe.load();URL.revokeObjectURL(objectUrl);}
}

export async function exportVideo({video,plan,includeAudio,signal,onProgress=()=>{}}) {
  if(!canRecord())throw Error('This browser cannot export video. Try current Chrome or Edge.');
  const src=await loadMetadata(video,signal);await seekZero(video,signal);
  const size=fitDimensions(src.width,src.height,1920,1920*1080);
  const canvas=document.createElement('canvas');Object.assign(canvas,size);
  const ctx=canvas.getContext('2d',{alpha:false});
  if(!ctx)throw Error('This browser could not allocate an export canvas.');
  const capture=canvas.captureStream(0);
  let tracks=capture.getVideoTracks(),videoTrack=tracks[0];
  if(!videoTrack)throw Error('Canvas video recording is unavailable.');
  if(typeof videoTrack.requestFrame!=='function') {
    videoTrack.stop();tracks=canvas.captureStream(30).getVideoTracks();videoTrack=tracks[0];
  }
  const audio=captureAudio(video,includeAudio), all=[...tracks,...audio];
  const stream=new MediaStream(all);
  const paint=t=>{ctx.drawImage(video,0,0,size.width,size.height);drawOverlay(ctx,plan,t,size.width,size.height);videoTrack.requestFrame?.();};
  let collect;
  try {
    const {rec}=newRecorder(stream,audio.length>0);
    collect=recording(rec,signal);rec.start(300);paint(0);
    const progress=await playFrames(video,{signal,onProgress,frame:paint});
    if(progress.sampled<5||progress.skipped>Math.max(10,progress.sampled*.18)||Math.abs(progress.elapsed-src.duration)>Math.max(.85,src.duration*.085))
      throw Error('Playback timing did not hold during export. Keep the tab visible and try again.');
    const blob=await collect.finish();
    const verified=await verifyBlob(blob,{...size,duration:src.duration},signal);
    return {blob,extension:blob.type==='video/mp4'?'mp4':'webm',audio:audio.length>0,...size,duration:verified.duration};
  }finally{collect?.cleanup();all.forEach(track=>track.stop());}
}

export async function makeSample(signal,onProgress=()=>{}) {
  if(!canRecord())throw Error('This browser cannot generate the sample. Choose your own video.');
  const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
  const ctx=canvas.getContext('2d',{alpha:false});
  const stream=canvas.captureStream(30),{rec}=newRecorder(stream,false,1_100_000);
  let collect;
  try {
    collect=recording(rec,signal,10_000_000);
    const paint=t=>{
      ctx.fillStyle='#324550';ctx.fillRect(0,0,640,360);
      ctx.fillStyle='#445139';ctx.fillRect(0,162,640,198);
      ctx.fillStyle='#99806a';ctx.beginPath();ctx.moveTo(159,329);ctx.lineTo(360,181);ctx.lineTo(482,287);ctx.closePath();ctx.fill();
      ctx.strokeStyle='#e0d3bc';ctx.lineWidth=1;
      for(const p of [[83,231],[503,232]]){ctx.beginPath();ctx.moveTo(220,318);ctx.lineTo(...p);ctx.stroke();}
      ctx.fillStyle='#fffbcf';ctx.font='12px monospace';ctx.fillText('SYNTHETIC MOTION TEST / NOT A GAME',12,25);
      const s=(t-.6)*30;
      if(s>=0&&s<=32&&!(s>13&&s<15)){
        const x=198+8.6*s,y=276-8.9*s+.154*s*s;
        ctx.fillStyle='#fffadf';ctx.beginPath();ctx.arc(x,y,3.15,0,Math.PI*2);ctx.fill();
      }
    };
    paint(0);rec.start(200);
    const started=performance.now();
    await new Promise((resolve,reject)=>{
      let request;
      const stop=()=>{cancelAnimationFrame(request);reject(abortReason());};
      signal?.addEventListener('abort',stop,{once:true});
      const tick=now=>{
        if(signal?.aborted){signal?.removeEventListener('abort',stop);reject(abortReason());return;}
        const t=(now-started)/1000;paint(t);onProgress(Math.min(1,t/SYNTH_DURATION));
        if(t>=SYNTH_DURATION){signal?.removeEventListener('abort',stop);resolve();}
        else request=requestAnimationFrame(tick);
      };
      request=requestAnimationFrame(tick);
    });
    const blob=await collect.finish();
    return new File([blob],'Synthetic-ball-motion.'+(blob.type==='video/mp4'?'mp4':'webm'),{type:blob.type});
  }finally{collect?.cleanup();stream.getTracks().forEach(t=>t.stop());}
}
