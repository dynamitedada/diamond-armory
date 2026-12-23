const $=id=>document.getElementById(id), video=$('video')
const base="https://diamondtrace-play-lab.onrender.com"
let urls={}, token
const field=$('field')
field.onsubmit=e=>e.preventDefault()
field.oninput=()=>{
 const a=+field.elements.age.value,b=+field.elements.bases.value,m=+field.elements.mound.value
 const warn=(m&&b&&(m/b<.54||m/b>.86))||(a&&b&&(a<=10?(b<50||b>70):a<=12?(b<60||b>75):a<=14?(b<70||b>90):(b<80||b>90)))
 $('advice').textContent=warn?'Unusual combination. Double-check your league dimensions before uploading.':'Field details are optional. Image speed is shown in pixels per second.'
 $('advice').style.color=warn?'#ffce60':''
}
let job,summary,view,active=-1
function show(id){for(const n of ['start','busy','result'])$(n).hidden=n!==id}
function busy(message,p){$('stage').textContent=message;$('progress').value=p;$('pct').textContent=p+'%'}
function error(e){show('start');$('error').textContent=e.message;sessionStorage.removeItem('lab-job')}
async function api(url,options={}){
 const r=await fetch(url,{headers:token?{"X-Job":token}:{},cache:'no-store',...options})
 if(r.status===204)return
 const data=await r.json().catch(()=>({}))
 if(!r.ok)throw Error(data.error||'Session unavailable. Reload the page and try again.')
 return data
}
async function analyze(file){
 if(file&&file.size>=Number(document.body.dataset.mb)*1024*1024)return error(Error('This file is too large. Trim the clip and try again.'))
 if(!field.reportValidity())return
 const form=new FormData(field)
 urls.source=URL.createObjectURL(file)
 sessionStorage.setItem('clipname',file.name)
 token=null
 if(file)form.append('video',file);else form.append('sample','1')
 show('busy');busy('Connecting to the processor',0)
 try{let warm
 for(let i=0;i<12;i++){
   try{warm=await api(base+'/ready');if(warm.tracker)break}catch{}
   await new Promise(r=>setTimeout(r,5000))
 }
 if(!warm?.tracker)throw Error('Processor unavailable. Please try again later.')
 busy('Uploading clip',1)
 const data=await api(base+'/upload',{method:'POST',body:form})
 sessionStorage.setItem('lab-job',data.token);poll(data.token)}catch(e){error(e)}
}
async function poll(id,retries=0){
 token=id;job=base+'/job'
 show('busy')
 try{
 const data=await api(job)
 if(data.status==='error')return error(Error(data.message))
 if(data.status==='ready'){
   busy('Loading replay',99)
   for(const k of ['replay','data']){
     const r=await fetch(base+'/'+k,{headers:{'X-Job':id}})
     if(!r.ok)throw Error('Download failed. Try again.')
     urls[k==='replay'?'tracked':'json']=URL.createObjectURL(await r.blob())
   }
   return review(data)
 }
 busy(data.message,data.progress)
 setTimeout(()=>poll(id),2500)
 }catch(e){
   if(retries<4){$('stage').textContent='Reconnecting to your clip';setTimeout(()=>poll(id,retries+1),3000*(retries+1))}
   else error(e)
 }
}
function switchTo(which){
 if(view===which)return
 const at=video.currentTime,play=!video.paused,rate=video.playbackRate
 view=which
 for(const id of ['source','tracked'])$(id).setAttribute('aria-pressed',String(which===id))
 video.onloadedmetadata=()=>{video.currentTime=at;video.playbackRate=rate;if(play)video.play().catch(()=>{})}
 video.src=urls[which]
}
function review(data){
 summary=data.summary
 show('result');$('name').textContent=sessionStorage.getItem('clipname')||'Game clip'
 $('source').hidden=!urls.source
 const info=summary.field
 $('context').textContent=[info.field,info.age&&info.age+'U',info.bases&&info.bases+' ft bases',info.mound&&info.mound+' ft mound',...info.warnings,summary.review].filter(Boolean).join(' · ')
 $('stats').textContent=summary.events.length+' segments · '+summary.events.reduce((n,e)=>n+e.positions,0)+' detected positions · '+(summary.frames/summary.fps).toFixed(1)+' s'
 $('export').href=urls.tracked;$('export').download='DiamondTrace.mp4';$('json').href=urls.json;$('json').download='Tracking.json'
 $('list').replaceChildren()
 if(!summary.events.length)$('list').textContent='No reliable flight found. Try a steadier view with the ball visible against the field.'
 for(const e of summary.events){
 const b=document.createElement('button'),time=document.createElement('b'),label=document.createElement('span'),detail=document.createElement('small')
 time.textContent=(e.start/summary.fps).toFixed(2)+'s'
 label.textContent=e.text;detail.textContent=e.positions+' detections · '+e.mean_px_s+' px/s · '+((e.end-e.start)/summary.fps).toFixed(2)+' s'
 label.append(detail);b.append(time,label)
 b.onclick=()=>{if(video.getBoundingClientRect().top<0)video.scrollIntoView({block:'start'});video.currentTime=e.start/summary.fps;video.play().catch(()=>{})}
 $('list').append(b)
 }
 switchTo('tracked')
}
video.ontimeupdate=()=>{
 if(!summary)return
 const f=Math.round(video.currentTime*summary.fps)
 const idx=summary.events.findIndex(e=>e.start<=f&&e.end>=f)
 if(idx===active)return
 active=idx
 Array.from($('list').children).forEach((b,i)=>b.classList.toggle('active',i===idx))
}
function step(n){video.pause();video.currentTime=Math.max(0,(Math.round(video.currentTime*summary.fps)+n+.01)/summary.fps)}
$('prev').onclick=()=>step(-1);$('next').onclick=()=>step(1)
$('tracked').onclick=()=>switchTo('tracked');$('source').onclick=()=>switchTo('source')
$('choose').onclick=()=>$('file').click()
$('file').onchange=e=>{const f=e.target.files[0];if(f)analyze(f);e.target.value=''}
if($('demo'))$('demo').onclick=()=>analyze()
const drop=$('drop')
drop.ondragover=e=>{e.preventDefault();drop.classList.add('hover')}
drop.ondragleave=()=>drop.classList.remove('hover')
drop.ondrop=e=>{e.preventDefault();drop.classList.remove('hover');const f=e.dataTransfer.files[0];if(f)analyze(f)}
function reset(){Object.values(urls).forEach(u=>URL.revokeObjectURL(u));urls={};token=null;video.pause();video.removeAttribute('src');video.load();view=null;summary=null;active=-1;sessionStorage.removeItem('lab-job');$('error').textContent='';show('start')}
$('again').onclick=reset
$('remove').onclick=async()=>{
 if(!confirm('Delete this uploaded copy, tracking data and replay from the lab?'))return
 video.pause();video.removeAttribute('src');video.load()
 try{await api(job,{method:'DELETE'});reset()}catch(e){error(e)}
}
const last=sessionStorage.getItem('lab-job')
if(last)poll(last)

