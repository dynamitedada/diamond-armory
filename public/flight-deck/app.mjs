import {evidenceReport} from './play-evidence.mjs';
import {createBallTracker} from './detector.mjs?v=20261218-replay';
import {inferContext} from './field-context.mjs?v=20261218-replay';
import {inspectClipSound} from './sound-cue.mjs';
import {formatClock,validClip,loadMetadata,frameAPIAvailable,analyzeVideo,
        makeOverlay,drawOverlay,canRecord,exportVideo,makeSample} from './media.mjs';

const $=id=>document.getElementById(id);
const video=$('preview'), overlay=$('overlay'), ctx=overlay.getContext('2d');
const safeName=s=>s.replace(/\.[^.]+$/,'').replace(/[^a-zA-Z0-9_-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,85)||'baseball-clip';
let generation=0, clip=null, loading=null, result=null, plan=null, job=null, rendered=null, frameId=0;
let catalog=null, fileContext=null, contextError=false;
let recentObject=null;
const setupFocus=()=>document.querySelector('input[name=mode]:checked')?.value??'auto';
$('sample').hidden=!canRecord();
$('openFile').addEventListener('click',()=>$('file').click());
$('replaceFile').addEventListener('click',()=>$('file').click());
const stages=[...document.querySelectorAll('.sequence > li')];
function stage(active){
  stages.forEach((li,i)=>{if(i===active)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');});
}
video.setAttribute('controlsList','nofullscreen noremoteplayback nodownload');
video.disableRemotePlayback=true;

function showError(message,target='error'){
  const node=$(target);node.textContent=message||'';node.hidden=!message;
}

function status(label,fraction){
  $('workStatus').hidden=!label;$('statusText').textContent=label;
  if(label)$('progress').value=Math.max(0,Math.min(100,Number(fraction||0)*100));
}

function resetEncoded(){
  const encoded=$('encodedPreview');encoded.pause();encoded.removeAttribute('src');encoded.load();
  if(rendered)URL.revokeObjectURL(rendered.url);
  rendered=null;$('downloadReady').hidden=true;$('downloadVideo').removeAttribute('href');
  $('fileInfo').textContent='';
}

function clearOverlay(){if(ctx)ctx.clearRect(0,0,overlay.width,overlay.height);}

function stopPreviewFrames() {
  if(frameId&&frameAPIAvailable(video))video.cancelVideoFrameCallback(frameId);
  frameId=0;clearOverlay();
}

function armOverlay() {
  stopPreviewFrames();
  if(!ctx||!plan?.candidate||!frameAPIAvailable(video)||!clip)return;
  const gen=generation, keep=plan;
  const draw=(_,meta)=>{
    frameId=0;
    if(gen!==generation||keep!==plan||job)return;
    clearOverlay();
    if(!video.seeking&&Number.isFinite(meta.mediaTime))drawOverlay(ctx,keep,meta.mediaTime,overlay.width,overlay.height);
    frameId=video.requestVideoFrameCallback(draw);
  };
  frameId=video.requestVideoFrameCallback(draw);
}
video.addEventListener('seeking',clearOverlay);
video.addEventListener('emptied',clearOverlay);

function controls(){
  const busy=Boolean(job), ready=Boolean(clip?.meta), browser=frameAPIAvailable(video);
  $('file').disabled=busy;$('sample').disabled=busy;
  $('openFile').disabled=busy;$('replaceFile').disabled=busy;
  stage(result&&job?.kind!=='analyze'?2:ready||job?.kind==='analyze'?1:0);
  $('analyze').disabled=busy||!ready||!browser;
  for(const el of document.querySelectorAll('input[name=mode], #fieldHint, #ageHint, #audio'))el.disabled=busy;
  $('cancel').hidden=!busy;
  $('cancelExport').hidden=job?.kind!=='export';
  $('createExport').disabled=busy||!plan?.candidate||!canRecord();
  $('saveLog').disabled=busy||!result;
  if(!busy)video.controls=true;
}

function updateContext(){
  $('fieldLink').hidden=true; $('fieldLink').removeAttribute('href');
  if(!clip){$('contextNote').textContent='Clues from the filename appear here. No field information is required.';fileContext=null;return;}
  if(!catalog){$('contextNote').textContent=contextError?'Field atlas unavailable; you can still analyze.':'Checking optional filename clues…';return;}
  const context=inferContext(clip.file.name,catalog,$('fieldHint').value);
  fileContext=context;
  if(context.age&&!$('ageHint').value)$('ageHint').placeholder='Filename suggests '+context.age+'U';
  const notes=[];
  if(context.age)notes.push('Filename: '+context.age+'U.');
  if(context.setup)notes.push(context.setup+(context.setup.endsWith('.')?'':'.'));
  if(context.matched){
    const f=context.matched;
    notes.push('Matched '+f.name+' · '+f.city+'.');
    if(Array.isArray(f.printed)&&f.printed.length===3)notes.push('Printed LF / CF / RF: '+f.printed.join(' / ')+' ft.');
    if(typeof f.url==='string'&&/^https:\/\/dynamitedada\.github\.io\//i.test(f.url)){
      $('fieldLink').href=f.url;$('fieldLink').textContent='Open '+f.name+' in FieldVision ↗';$('fieldLink').hidden=false;
    }
  }
  notes.push(context.note);
  $('contextNote').textContent=notes.filter(Boolean).join(' ');
}

async function prepareCatalog(){
  try{
    const response=await fetch('./field-context.json',{cache:'force-cache'});
    if(!response.ok)throw Error();
    const value=await response.json();
    if(!Array.isArray(value.fields))throw Error();
    catalog=value;
  }catch{contextError=true;}
  updateContext();
}
void prepareCatalog();
$('fieldHint').addEventListener('input',updateContext);

async function pick(file){
  if(job||!file)return;
  const invalid=validClip(file);
  if(invalid){showError(invalid);return;}
  generation++;
  const gen=generation;
  loading?.abort();loading=new AbortController();
  result=null;plan=null;fileContext=null;resetEncoded();stopPreviewFrames();
  $('review').hidden=true;showError('');showError('','reviewError');status('',0);
  video.pause();video.removeAttribute('src');video.load();
  if(recentObject)URL.revokeObjectURL(recentObject);
  const url=recentObject=URL.createObjectURL(file);
  clip={file,url,meta:null};
  $('filename').textContent=file.name;$('fileState').textContent='OPENING';
  $('dropZone').hidden=true;$('previewWrap').hidden=false;
  $('ageHint').value='';$('ageHint').placeholder='e.g. 13';$('fieldHint').value='';
  video.src=url;video.load();updateContext();controls();
  try{
    const meta=await loadMetadata(video,loading.signal);
    if(gen!==generation)return;
    clip.meta=meta; overlay.width=meta.width;overlay.height=meta.height;
    $('fileState').textContent=meta.duration.toFixed(1)+' S · '+meta.width+'×'+meta.height;
    if(!frameAPIAvailable(video))showError('This browser can play the clip but cannot expose the frame timestamps needed for analysis. Try current desktop Chrome or Edge.');
  }catch(error){
    if(gen!==generation||error.name==='AbortError')return;
    $('fileState').textContent='NOT SUPPORTED';showError(error.message||'Could not open the clip.');
  }finally{if(gen===generation)controls();}
}
$('file').addEventListener('change',()=>{const f=$('file').files?.[0];$('file').value='';void pick(f);});
for(const id of ['dropZone','viewport']){
  const target=$(id);
  target.addEventListener('dragover',event=>{event.preventDefault();if(!job)target.classList.add('over');});
  target.addEventListener('dragleave',()=>target.classList.remove('over'));
  target.addEventListener('drop',event=>{event.preventDefault();target.classList.remove('over');void pick(event.dataTransfer.files?.[0]);});
}

function begin(kind){
  const id=generation, ac=new AbortController();
  job={id,kind,ac};stopPreviewFrames();
  video.pause();video.muted=true;video.playbackRate=1;video.controls=false;
  controls();return job;
}
function end(finished,mute){
  if(finished!==job)return;
  job=null;status('',0);video.pause();video.muted=mute;controls();armOverlay();
}
function cancelJob(){job?.ac.abort();}
$('cancel').addEventListener('click',cancelJob);
$('cancelExport').addEventListener('click',cancelJob);

function selectedAge(){
  const n=Number($('ageHint').value);
  return Number.isInteger(n)&&n>=5&&n<=18?n:fileContext?.age??null;
}

$('sample').addEventListener('click',async()=>{
  if(job)return;
  const mute=video.muted,active=begin('sample');
  let sample=null;
  showError('');status('Generating synthetic sample…',0);
  try{sample=await makeSample(active.ac.signal,p=>status('Generating synthetic sample…',p));}
  catch(e){showError(e.name==='AbortError'?'Sample canceled.':e.message||'Could not generate a sample.');}
  finally{end(active,mute);}
  if(sample&&!active.ac.signal.aborted)void pick(sample);
});

const certainty = c=>c==='candidate'?'Candidate':c==='observed'?'Observed cue':'Unknown';

function displayReview(){
  const r=result.result, met=r.metrics??{}, quality=result.scan;
  plan=makeOverlay(r);$('resultState').textContent=r.status==='candidate'?'03 / CANDIDATE':r.status==='ambiguous'?'03 / AMBIGUOUS':'03 / UNRESOLVED';
  const summary=r.status==='candidate'
    ? 'Candidate trail only: '+(Number(met.trackedFrames)||plan.points.filter(p=>p.support==='observed').length)+' supported frames. The play and physical stats are unverified.'
    : r.status==='ambiguous'
      ? 'Competing motion made the ball identity unclear. No tracking overlay is available.'
      : 'Not enough evidence for a ball trail.';
  const skipped=quality.skipped?(' Browser skipped at least '+quality.skipped+' presented frame'+(quality.skipped===1?'':'s')+'.'):'';
  $('reviewSummary').textContent=summary+skipped;
  const cue=$('soundCue');
  cue.hidden=!result.audioCue;
  cue.textContent=result.audioCue?'Audio-only cue at '+formatClock(result.audioCue.t)+'. This is a sharp sound, not verified contact or a synced video timestamp.':'';
  const rows=$('timeline');rows.replaceChildren();
  const events=Array.isArray(r.events)?r.events.filter(e=>Number.isFinite(e.t)&&e.t>=0&&e.t<=result.source.duration+.1&&typeof e.label==='string').sort((a,b)=>a.t-b.t).slice(0,32):[];
  for(const e of events){
    const li=document.createElement('li'),b=document.createElement('button'),tm=document.createElement('time');
    const name=document.createElement('span'),confidence=document.createElement('small');
    b.type='button';name.textContent=e.label.slice(0,110);tm.textContent=formatClock(e.t);confidence.textContent=certainty(e.certainty);
    tm.dateTime='PT'+Number(e.t.toFixed(3))+'S';
    b.append(tm,name,confidence);li.append(b);rows.append(li);
    b.addEventListener('click',()=>{if(job||!clip?.meta)return;video.pause();video.currentTime=Math.min(clip.meta.duration-.002,e.t);$('previewWrap').scrollIntoView({block:'nearest'});});
  }
  if(!events.length){const li=document.createElement('li');li.className='quiet';li.textContent='No reliable play cues were detected.';rows.append(li);}
  $('encodeSettings').hidden=!plan.candidate;
  $('formatHint').textContent=canRecord()?'Export takes about the length of the clip. Keep this tab in view.':'Video recording isn’t available in this browser. Try current Chrome or Edge.';
  $('review').hidden=false;
}

$('analyze').addEventListener('click',async()=>{
  if(job||!clip?.meta)return;
  const mute=video.muted,active=begin('analyze'),mode=setupFocus();
  result=null;plan=null;resetEncoded();showError('');showError('','reviewError');
  $('review').hidden=true;status('Reading video frames…',.03);
  try{
    const next=await analyzeVideo({video,mode,signal:active.ac.signal,createBallTracker,onProgress:p=>status('Checking motion in source frames…',p*.91)});
    if(generation!==active.id||active.ac.signal.aborted)return;
    status('Cross-checking motion and sound…',.94);
    const audioCue=await inspectClipSound(clip.file,active.ac.signal);
    if(generation!==active.id||active.ac.signal.aborted)return;
    result={...next,mode,age:selectedAge(),context:fileContext?.matched??null,audioCue};
    status('Reviewing evidence…',.98);
    displayReview();
  }catch(e){showError(e.name==='AbortError'?'Analysis canceled.':e.message||'Could not finish the analysis.');}
  finally{end(active,mute);}
  if(result&&generation===active.id){
    if(plan?.points.length)video.currentTime=Math.max(0,Math.min(result.source.duration-.01,plan.points[0].t));
    $('reviewHeading').focus({preventScroll:true});
    $('review').scrollIntoView({block:'nearest'});
  }
});

$('createExport').addEventListener('click',async()=>{
  if(job||!plan?.candidate)return;
  const mute=video.muted,active=begin('export');
  showError('','reviewError');resetEncoded();status('Preparing the overlay export…',.02);
  const audio=$('audio').checked;
  try{
    const out=await exportVideo({video,plan,includeAudio:audio,signal:active.ac.signal,onProgress:p=>{
      const msg='Recording overlay · '+Math.round(p*100)+'%';
      status(msg,p);$('formatHint').textContent=msg+'. Keep this tab in view.';
    }});
    if(generation!==active.id||active.ac.signal.aborted)return;
    rendered={...out,url:URL.createObjectURL(out.blob)};
    $('downloadVideo').href=rendered.url;$('downloadVideo').download=safeName(clip.file.name)+'-flight-deck.'+out.extension;
    $('encodedPreview').src=rendered.url;
    $('fileInfo').textContent=out.extension.toUpperCase()+' · '+out.width+'×'+out.height+' · '+(out.audio?'source audio track included':'video only')+
      (out.duration===null?' · browser did not report container duration':'');
    $('downloadReady').hidden=false;$('formatHint').textContent='Encoded preview is ready to review.';
  }catch(e){showError(e.name==='AbortError'?'Export canceled.':e.message||'Could not export video.','reviewError');$('formatHint').textContent='Keep this tab in view during export.';}
  finally{end(active,mute);}
});

$('saveLog').addEventListener('click',()=>{
  if(!result||job||!clip)return;
  const data=evidenceReport({result,sourceName:clip.file.name});
  const href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}));
  const a=document.createElement('a');a.href=href;a.download=safeName(clip.file.name)+'-play-review.json';
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),2500);
});

window.addEventListener('pagehide',()=>{loading?.abort();cancelJob();});
controls();

