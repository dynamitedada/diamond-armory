/* Dependency-free image-space candidate tracker for local video review.
 * No camera-depth, speed, distance, contact, possession or scoring inference.
 * Input is packed RGBA at strictly increasing presentation times (seconds).
 * A caller can flag omitted presentation frames before the current observation.
 */
const MODES=new Set(['auto','offense','defense']);
const MIN_POINTS=7,MAX_FRAME_COUNT=3600,MAX_PIXELS=600000;
const MAX_CANDIDATES=30,MAX_GAP_SECONDS=.142,LOOKBACK=5;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const hyp=Math.hypot;

function cameraDelta(cur,prev,samples,w,h){
  let sum=0, large=0;
  for(const p of samples){
    const d=Math.abs(cur[p]-prev[p]);sum+=d;if(d>=22)large++;
  }
  const n=samples.length,m=sum/Math.max(n,1),frac=large/Math.max(n,1);
  if(m<1.45||(frac<.025&&m<2.4))return {dx:0,dy:0,unclear:false};
  const textured=[];
  for(const p of samples){
    if(Math.abs(prev[p-1]-prev[p+1])+Math.abs(prev[p-w]-prev[p+w])>=12)textured.push(p);
  }
  const R=clamp(Math.round(w/105),2,8);
  const evalShift=(dx,dy)=>{
    let err=0;
    const off=dx+dy*w;
    for(const p of textured){
      const q=p-off;
      err+=Math.abs(cur[p]-prev[q])+Math.abs(cur[p+1]-prev[q+1])+Math.abs(cur[p+w]-prev[q+w]);
    }
    return err/Math.max(1,textured.length*3);
  };
  if(textured.length>=14){
    let bx=0,by=0,base=evalShift(0,0),best=base;
    for(let dy=-R;dy<=R;dy++)for(let dx=-R;dx<=R;dx++){
      if(!dx&&!dy)continue;
      const e=evalShift(dx,dy)+.04*(Math.abs(dx)+Math.abs(dy));
      if(e<best){best=e;bx=dx;by=dy;}
    }
    if((bx||by)&&base-best>=Math.max(1.35,base*.34)&&best<18){
      // Require the shift to explain the scene globally, not only a local mover.
      let residual=0,unsettled=0,off=bx+by*w;
      for(const p of samples){
        const d=Math.abs(cur[p]-prev[p-off]);residual+=d;if(d>=22)unsettled++;
      }
      if(residual/n<m*.80&&unsettled/n<.23)return {dx:bx,dy:by,unclear:false};
    }
  }
  return {dx:0,dy:0,unclear:(m>19&&frac>.25)||(m>9&&frac>.22)};
}

function pixelCandidates(rgba,cur,prev,w,h,dx,dy,mask,queue){
  mask.fill(0);
  const border=Math.max(5,Math.abs(dx)+2,Math.abs(dy)+2);
  const wide=w/640,limit=Math.round(clamp(100*wide*wide,18,235));
  const maxSide=Math.round(clamp(21*wide,7,32));
  const ring=clamp(Math.round(4*wide),3,6);
  const start=Math.max(border,ring),nx=ring*w,move=dy*w+dx;
  for(let y=start;y<h-start;y++){
    const row=y*w;
    for(let x=start;x<w-start;x++){
      const p=row+x,q=p-move,d=cur[p]-prev[q];
      if(d<13&&d>-19)continue;
      // Only new local contrast counts. A newly empty previous ball position is
      // not a dark candidate on a flat background.
      const center=cur[p], surround=(cur[p-ring]+cur[p+ring]+cur[p-nx]+cur[p+nx]+cur[p-nx-2]+cur[p-nx+2]+cur[p+nx-2]+cur[p+nx+2])/8;
      const contrast=center-surround;
      if(d>=13&&contrast>=11)mask[p]=1;
      else if(d<=-19&&contrast<=-15)mask[p]=-1;
    }
  }
  let tags=0;const out=[];
  for(let y=start;y<h-start;y++)for(let x=start;x<w-start;x++){
    const k=y*w+x,sign=mask[k];
    if(!sign)continue;
    queue[0]=k;mask[k]=0;
    let rd=0,wr=1,minx=x,maxx=x,miny=y,maxy=y;
    let sumx=0,sumy=0,total=0,peak=0,sat=0;
    while(rd<wr){
      const p=queue[rd++],py=Math.floor(p/w),px=p-py*w;
      if(px<minx)minx=px;if(px>maxx)maxx=px;if(py<miny)miny=py;if(py>maxy)maxy=py;
      const d=Math.abs(cur[p]-prev[p-move]),z=Math.min(d,83);
      sumx+=(px+.5)*z;sumy+=(py+.5)*z;total+=z;if(d>peak)peak=d;
      const c=p*4,R=rgba[c],G=rgba[c+1],B=rgba[c+2];sat+=Math.max(R,G,B)-Math.min(R,G,B);
      for(let iy=-1;iy<=1;iy++)for(let ix=-1;ix<=1;ix++){
        if(!ix&&!iy)continue;
        const j=p+iy*w+ix;
        if(mask[j]!==sign)continue;
        mask[j]=0;queue[wr++]=j;
      }
    }
    const ww=maxx-minx+1,hh=maxy-miny+1;
    if(wr>limit||ww>maxSide||hh>maxSide||peak<(sign>0?16:23)||total===0)continue;
    tags++;
    const fill=wr/(ww*hh),neutral=clamp(1-(sat/wr)/130,0,1);
    const streak=Math.max(ww,hh)/Math.max(1,Math.min(ww,hh));
    let q=.21+.35*clamp((peak-10)/65,0,1)+.19*fill+.20*neutral;
    if(wr===1)q-=.065;
    if(sign<0)q-=.095;
    if(streak>7)q-=.055;
    if(q>=.36)out.push({x:sumx/total,y:sumy/total,area:wr,sign,q});
  }
  out.sort((a,b)=>b.q-a.q);
  return {crowded:tags>Math.max(110,Math.round(w*h/1800)),candidates:out.slice(0,MAX_CANDIDATES)};
}

function rankPaths(frames,w,h){
  const diag=hyp(w,h);
  let recent=[];
  const queue=[];
  const maxS=2.95*diag,minS=.014*diag;
  for(let i=0;i<frames.length;i++){
    const f=frames[i];
    if(f.barrier)recent=[];
    if(f.candidates.length===0)continue;
    recent=recent.filter(a=>i-a.i<=LOOKBACK&&f.t-a.t<=MAX_GAP_SECONDS);
    const curr=[];
    for(const d of f.candidates){
      const c={...d,i,t:f.t,wx:d.x-f.sx,wy:d.y-f.sy,seq:f.seq};
      const birth={prev:null,c,n:1,s:.85+d.q*.55,start:c,dx:0,dy:0,path:0,local:0,quality:d.q};
      const variants=[];
      for(const r of recent){
        const dt=f.t-r.t;
        if(dt<=0||dt>MAX_GAP_SECONDS)continue;
        const lag=i-r.i;
        for(const a of r.states){
          const vx=(c.wx-a.c.wx)/dt,vy=(c.wy-a.c.wy)/dt,v=hyp(vx,vy);
          if(v>maxS||v<minS)continue;
          const displacement=v*dt;
          if(displacement<.52)continue;
          if(lag>2&&a.n<3)continue;
          const areaRatio=Math.max(c.area,a.c.area)/Math.min(c.area,a.c.area);
          if(areaRatio>16&&lag>1)continue;
          let curve=0;
          if(a.prev){
            const e=hyp(c.wx-(a.c.wx+a.dx*dt),c.wy-(a.c.wy+a.dy*dt));
            const nominalTol=Math.max(1.7,diag*.0042);
            const cap=nominalTol*(1+.27*(lag-1))+.34*displacement;
            if(e>cap)continue;
            curve=e/cap;
          }
          const missed=lag-1;
          const cost=.56*curve*curve+.24*missed+.065*Math.log2(areaRatio)+.13*(c.sign!==a.c.sign);
          variants.push({prev:a,c,n:a.n+1,s:a.s+.87+d.q*.59-cost,start:a.start,
            dx:vx,dy:vy,path:a.path+displacement,local:curve,quality:a.quality+d.q});
        }
      }
      variants.sort((a,b)=>b.s-a.s);
      const keep=[];
      // A second plausible slope matters near gaps and crossing candidates.
      for(const a of variants){
        if(keep.some(b=>b.prev.c.i===a.prev.c.i&&hyp(a.prev.c.wx-b.prev.c.wx,a.prev.c.wy-b.prev.c.wy)<Math.max(2,diag*.003)&&hyp(a.dx-b.dx,a.dy-b.dy)<maxS*.09))continue;
        keep.push(a);
        if(keep.length>=2)break;
      }
      curr.push(birth,...keep);
      for(const a of keep)if(a.n>=MIN_POINTS){
        const dt=f.t-a.start.t,span=i-a.start.i+1,
          net=hyp(c.wx-a.start.wx,c.wy-a.start.wy),coverage=a.n/span;
        if(dt>=.14&&a.path>=Math.max(10,diag*.024)&&net>=Math.max(6,diag*.009)&&coverage>=.58&&net/a.path>.40&&a.quality/a.n>=.46){
          const score=a.s*(.66+.34*coverage)*(.84+.16*Math.min(1,net/a.path));
          queue.push({...a,score,coverage});
        }
      }
    }
    recent.push({i,t:f.t,states:curr});
    if(queue.length>2200){
      queue.sort((a,b)=>b.score-a.score);
      queue.length=650;
    }
  }
  queue.sort((a,b)=>b.score-a.score);
  return queue;
}
const unwrap=a=>{const p=[];for(;a;a=a.prev)p.push(a.c);return p.reverse();};

function choosePath(ranked,w,h){
  if(!ranked.length)return {status:'insufficient'};
  const best=ranked[0],samples=unwrap(best),known=new Map(samples.map(p=>[p.i,p]));
  const eps=Math.max(3.2,hyp(w,h)*.009);
  // Most runners-up are prefixes of the same path, not independent objects.
  for(const a of ranked.slice(1,650)){
    if(a.score<.68*best.score)break;
    const alt=unwrap(a),divergent=alt.filter(p=>{
      const same=known.get(p.i);
      if(same)return hyp(p.wx-same.wx,p.wy-same.wy)>eps;
      // Starts/ends that extend the same path by one or two frames are not rivals.
      return true;
    });
    if(divergent.length<6)continue;
    const co=alt.filter(p=>known.has(p.i));
    const far=co.filter(p=>{const q=known.get(p.i);return hyp(p.wx-q.wx,p.wy-q.wy)>eps;});
    const both=far.length>=5&&far.length>=.26*co.length;
    const disjoint=co.length<=2&&divergent.length>=.80*alt.length;
    if((both||disjoint)&&divergent.length>=Math.max(6,.32*alt.length)){
      return {status:'ambiguous',rivals:[samples,alt]};
    }
  }
  return {status:'candidate',samples,best};
}

function auditConcurrentEvidence(ranked,w,h,chosen){
  if(chosen.status!=='candidate')return chosen;
  const {samples,best}=chosen;
  const known=new Map(samples.map(p=>[p.i,p]));
  const separation=Math.max(5,hyp(w,h)*.014);
  // Audit independently eligible tracks using their original observations.
  // A shorter, concurrent trajectory does not become less real because the
  // leading path is longer. Multiple prefixes of one path are not a rival.
  // Like the first pass, keep a bounded shortlist. This is not exhaustive.
  for(const candidate of ranked.slice(1,650)){
    if(candidate===best||candidate.c.seq!==best.c.seq)continue;
    const alt=unwrap(candidate);
    let shared=0,far=0,firstFar=null,lastFar=null,nearby=0;
    for(const p of alt){
      const q=known.get(p.i);
      if(!q||p.seq!==q.seq)continue;
      shared++;
      const delta=hyp(p.wx-q.wx,p.wy-q.wy);
      if(delta>=separation){
        far++;
        if(firstFar===null)firstFar=p.t;
        lastFar=p.t;
      }else if(delta<=separation*.45)nearby++;
    }
    // Both paths must be directly observed together for a meaningful span.
    // Predicted gaps, disjoint episodes, and two nearby fits do not qualify.
    if(shared>=7&&far>=6&&far/shared>=.75&&far/alt.length>=.67&&
        nearby<=1&&lastFar-firstFar>=.14){
      return {status:'ambiguous',rivals:[samples,alt],reviewConflict:true};
    }
  }
  return chosen;
}


function materialize(samples,frames,w,h){
  const obs=[],segments=[];
  const norm=(t,x,y,support)=>({t,x:clamp(x/w,0,1),y:clamp(y/h,0,1),support});
  let estimated=0,gaps=0;
  for(let k=0;k<samples.length;k++){
    const a=samples[k],current=norm(a.t,a.x,a.y,'observed');
    obs.push(current);
    if(k+1===samples.length)break;
    const b=samples[k+1],dt=b.t-a.t,frameGap=b.i-a.i;
    if(frameGap>LOOKBACK||dt>MAX_GAP_SECONDS||a.seq!==b.seq){gaps++;continue;}
    let unpresented=false;
    for(let i=a.i+1;i<=b.i;i++)if(frames[i].omittedBefore){unpresented=true;break;}
    // Missing presentation callbacks are a hole in the input, not an image
    // where the ball was seen to become occluded. There is no frame to estimate.
    if(unpresented){gaps++;continue;}
    if(frameGap===1){
      if(dt<=.095)segments.push({from:current,to:norm(b.t,b.x,b.y,'observed'),support:'observed'});
      else gaps++;
      continue;
    }
    const p=samples[k-1],n=samples[k+2];
    if(!p||!n||a.i-p.i!==1||n.i-b.i!==1||p.seq!==b.seq||n.seq!==a.seq){gaps++;continue;}
    const vx=(b.wx-a.wx)/dt,vy=(b.wy-a.wy)/dt,s=hyp(vx,vy);
    const u0=(a.wx-p.wx)/(a.t-p.t),v0=(a.wy-p.wy)/(a.t-p.t);
    const u1=(n.wx-b.wx)/(n.t-b.t),v1=(n.wy-b.wy)/(n.t-b.t);
    if(Math.max(hyp(u0-vx,v0-vy),hyp(u1-vx,v1-vy))>22+.28*s){gaps++;continue;}
    let last=current,chain=[];
    for(let i=a.i+1;i<b.i;i++){
      const f=frames[i],u=(f.t-a.t)/dt;
      if(f.barrier||f.crowded){chain=[];break;}
      const x=a.wx+(b.wx-a.wx)*u+f.sx,y=a.wy+(b.wy-a.wy)*u+f.sy;
      if(x<1||x>w-1||y<1||y>h-1){chain=[];break;}
      chain.push(norm(f.t,x,y,'predicted'));
    }
    if(chain.length!==frameGap-1){gaps++;continue;}
    for(const p of chain){obs.push(p);estimated++;segments.push({from:last,to:p,support:'predicted'});last=p;}
    segments.push({from:last,to:norm(b.t,b.x,b.y,'observed'),support:'predicted'});
  }
  return {obs,segments,estimated,gaps};
}
const event=(t,type,label,certainty,detail)=>({t,type,label,certainty,detail});

export function createBallTracker({width,height,mode='auto'}={}){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<48||height<48||width*height>MAX_PIXELS)throw new RangeError('Use a downsampled frame of at least 48×48 and at most 600,000 pixels.');
  if(!MODES.has(mode))throw new TypeError('Choose auto, offense or defense.');
  const w=width,h=height,framePixels=w*h,frames=[];
  const mask=new Int8Array(framePixels),queue=new Int32Array(framePixels);
  let cur=new Uint8Array(framePixels),prev=new Uint8Array(framePixels);
  const samples=[];
  const stride=clamp(Math.round(Math.sqrt(framePixels/430)),8,26),margin=13;
  for(let y=margin;y<h-margin;y+=stride)for(let x=margin;x<w-margin;x+=stride)samples.push(y*w+x);
  const prevRGB=new Uint8Array(samples.length*3);
  let sx=0,sy=0,seq=0,cameraBreaks=0,translated=0,crowded=0,last=-Infinity,finished=null;
  return {
    get analyzedFrames(){return frames.length;},
    addFrame(rgba,t,{omittedBefore=0}={}){
      if(finished)throw new Error('Tracker is already finished.');
      if(!Number.isFinite(t)||t<0||t<=last)throw new RangeError('Frame presentation times must increase.');
      if(!ArrayBuffer.isView(rgba)||rgba.BYTES_PER_ELEMENT!==1||rgba.length!==framePixels*4)throw new TypeError('Expected packed RGBA bytes for one analysis frame.');
      if(!Number.isSafeInteger(omittedBefore)||omittedBefore<0)throw new RangeError('Omitted frame count must be a nonnegative integer.');
      if(frames.length>=MAX_FRAME_COUNT)throw new RangeError('Clip exceeds the analysis frame budget.');
      for(let i=0,p=0;i<framePixels;i++,p+=4)cur[i]=(77*rgba[p]+150*rgba[p+1]+29*rgba[p+2])>>8;
      let colorTotal=0,colorShift=0;
      for(let j=0;j<samples.length;j++){
        const p=samples[j]*4,k=j*3,R=rgba[p],G=rgba[p+1],B=rgba[p+2];
        const d=(Math.abs(R-prevRGB[k])+Math.abs(G-prevRGB[k+1])+Math.abs(B-prevRGB[k+2]))/3;
        colorTotal+=d;if(d>25)colorShift++;
        prevRGB[k]=R;prevRGB[k+1]=G;prevRGB[k+2]=B;
      }
      const cut=colorShift>samples.length*.71&&colorTotal>samples.length*31;
      let data={candidates:[],crowded:false},barrier=false;
      if(frames.length){
        if(t-last>MAX_GAP_SECONDS||cut){barrier=true;seq++;if(cut)cameraBreaks++;}
        else{
          const align=cameraDelta(cur,prev,samples,w,h);
          if(align.unclear){barrier=true;seq++;cameraBreaks++;}
          else{
            sx+=align.dx;sy+=align.dy;if(align.dx||align.dy)translated++;
            data=pixelCandidates(rgba,cur,prev,w,h,align.dx,align.dy,mask,queue);
            if(data.crowded){crowded++;data.candidates=[];}
          }
        }
      }
      if(barrier){sx=sy=0;}
      frames.push({t,sx,sy,seq,barrier,omittedBefore,...data});
      last=t;[cur,prev]=[prev,cur];
      return data.candidates.length;
    },
    finish(){
      if(finished)return finished;
      const ranked=rankPaths(frames,w,h),initial=choosePath(ranked,w,h),
        chosen=auditConcurrentEvidence(ranked,w,h,initial);
      const shared={mode,status:chosen.status,confidence:'limited',observations:[],segments:[],events:[],
        metrics:{analyzedFrames:frames.length,trackedFrames:0,estimatedFrames:0,physical:null,cameraBreaks},
        notes:[],review:{method:'concurrent-evidence-v1',
          state:chosen.status==='ambiguous'?'conflicting':chosen.status==='candidate'?'candidate_only':'unsupported',
          ballIdentity:'unconfirmed',outcome:'unresolved'}};
      if(translated)shared.notes.push('Small camera shifts were aligned in image space; no camera depth was measured.');
      if(crowded)shared.notes.push('Heavy scene motion prevented usable detections on some frames.');
      if(cameraBreaks)shared.notes.push('Unexplained camera movement or a cut split the evidence. No trail crosses that boundary.');
      if(chosen.status==='ambiguous'){
        shared.notes.push(chosen.reviewConflict
          ?'A shorter competing path was also seen at the same times. Review withheld the trail and play result.'
          :'Competing motion paths were similarly plausible. No ball trace or play outcome was selected.');
        shared.events.push(event(chosen.rivals[0][0].t,'competing_paths','Competing ball-sized motion','unknown','Check the source clip. A second ball or another moving detail could produce these paths.'));
        return finished=shared;
      }
      if(chosen.status==='insufficient'){
        shared.notes.push('No continuous ball-sized motion path passed review. No trail, physical telemetry, or score was produced.');
        shared.events.push(event(frames[0]?.t??0,'unresolved','Ball and play unresolved','unknown','Retain the original, or try a steadier, shorter clip before relying on an overlay.'));
        return finished=shared;
      }
      const {samples,best}=chosen,{obs,segments,estimated,gaps}=materialize(samples,frames,w,h);
      const first=obs[0],end=obs.at(-1);
      shared.observations=obs;shared.segments=segments;
      shared.confidence=samples.length>=13&&best.coverage>=.73&&!gaps?'moderate':'limited';
      shared.metrics={...shared.metrics,trackedFrames:samples.length,estimatedFrames:estimated,
        durationSeconds:end.t-first.t,physical:null};
      shared.events.push(event(first.t,'flight_begin','Ball-flight candidate starts','candidate',
        mode==='offense'?'Offense review. Bat contact and hit type are not verified.':
        mode==='defense'?'Defense review. Throw release and catch are not verified.':
        'Image-space motion only; pitch, hit, and throw type are not identified.'));
      if(estimated)shared.events.push(event(obs.find(p=>p.support==='predicted').t,'short_gap','Short gap estimated','candidate','Dashed portions interpolate between nearby observations. They are not detections.'));
      shared.events.push(event(end.t,'last_observation','Last candidate observation','candidate','Not a verified catch, landing, wall crossing, tag or out.'));
      shared.events.push(event(end.t,'outcome_unresolved','Play result unresolved','unknown','No score or safe/out decision was inferred.'));
      shared.notes.push('Colored points belong to a motion candidate. An indistinguishable moving graphic can pass this check; ball identity is unconfirmed. Dashed links are estimates.');
      shared.notes.push('Speed, distance, launch angle and scoring are withheld because camera depth and the play outcome were not independently verified.');
      if(gaps)shared.notes.push('Unsupported gaps were not connected.');
      return finished=shared;
    },
  };
}

export function analyzeRgbaFrames({frames,width,height,mode='auto',signal,onProgress}={}){
  if(!Array.isArray(frames))throw new TypeError('Expected an array of {t,data} frames.');
  const tracker=createBallTracker({width,height,mode});
  frames.forEach(({t,data,omittedBefore},i)=>{
    if(signal?.aborted)throw new DOMException('Canceled','AbortError');
    tracker.addFrame(data,t,{omittedBefore});
    if(i%15===0||i===frames.length-1)onProgress?.((i+1)/frames.length);
  });
  return tracker.finish();
}
export const analyzeFrames=analyzeRgbaFrames;

