/** Local, inspectable evidence, not an official scoring record. */
const modes=new Set(['auto','offense','defense']);
const validPoint=(p,d)=>Number.isFinite(p?.t)&&p.t>=0&&p.t<=d+.1
  &&Number.isFinite(p.x)&&p.x>=0&&p.x<=1&&Number.isFinite(p.y)&&p.y>=0&&p.y<=1
  &&['observed','predicted'].includes(p.support);
const isoPoint=({t,x,y,support})=>({t,x,y,support});
export function evidenceReport({result:{result:r,source,scan,mode,age,context,audioCue},sourceName}){
  const durationSeconds=source.duration;
  const track=r.status==='candidate';
  const observations=track?(r.observations??[]).filter(p=>validPoint(p,durationSeconds)).map(isoPoint):[];
  const links=track?(r.segments??[]).filter(s=>validPoint(s.from,durationSeconds)&&validPoint(s.to,durationSeconds)
        &&s.from.t<s.to.t&&['observed','predicted'].includes(s.support)):[]; 
  const cues=(r.events??[]).filter(e=>Number.isFinite(e?.t)&&e.t>=0&&e.t<=durationSeconds+.1)
    .map(({t,type,label,certainty,detail})=>({t,type,label,certainty,detail}))
    .sort((a,b)=>a.t-b.t);
  return {schema:'diamondtrace-flight-review/v2',
    sourceName,durationSeconds,sourcePixels:{width:source.width,height:source.height},
    playFocus:modes.has(mode)?mode:'auto',inferredPlay:null,ageHint:age??null,
    fieldContext:context?{name:context.name,city:context.city,url:context.url,use:'Context only; not camera calibration.'}:null,
    status:r.status,metrics:{...r.metrics,physical:null},
    frames:{sampled:scan.sampled,skipped:scan.skipped,clock:'browser media presentation time (seconds); decoder completeness not guaranteed'},
    motion:{coordinateSystem:'normalized image coordinates, top left origin',identityConfirmed:false,observations,
      links:links.map(({from,to,support})=>({from:isoPoint(from),to:isoPoint(to),support}))},
    review:r.review??null,events:cues,
    audioCue:audioCue?{...audioCue,clock:'clip audio clock; not verified aligned with video',confirmedContact:false}:null,
    notes:r.notes??[],scorekeeping:'Unconfirmed. No official result or score is assigned.'};
}
