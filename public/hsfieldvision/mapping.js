// Shared by the site and data checks. The input is data only, in 448px survey coordinates.
function compileAtlas(db, schools, base) {
  const survey = ([key,name,lat,lng,z,base,wall,type,note,url])=>{
let R=Math.PI/180,S=256*2**z,unit=156543.033928*Math.cos(lat*R)/2**z/.3048,[x,y]=base,phi=Math.atan2(base[4]-x,y-base[5]),angle=+(phi/R).toFixed(2)
let H=[+(Math.atan(Math.sinh(Math.asinh(Math.tan(lat*R))-(y-224)*2*Math.PI/S))/R).toFixed(7),+(lng+(x-224)*360/S).toFixed(7)]
let points=a=>Array.from({length:a.length/2},(_,i)=>{let dx=a[2*i]-x,dy=a[2*i+1]-y;return [Math.round((dx*Math.cos(phi)+dy*Math.sin(phi))*unit),Math.round((-dx*Math.sin(phi)+dy*Math.cos(phi))*unit)]})
let path=points(wall),bases=points(base),profile=[],cross=([x,y],[u,v])=>x*v-y*u
for(let i=0;i<=4;i++){let a=(i-2)*Math.PI/8,d=[Math.sin(a),-Math.cos(a)],dist=0
for(let j=1;j<path.length;j++){let p=path[j-1],e=path[j].map((x,k)=>x-p[k]),t=cross(p,d)/cross(d,e),u=cross(p,e)/cross(d,e);if(t>=0&&t<=1&&u>0){dist=5*Math.round(u/5);break}}
profile.push(dist)}
return {key,name,H,angle,bases,path,profile,type,note,url}
}
  const slug = x => x.id||x.u.split('/').slice(4,6).join('/')
  const teams = new Map(schools.map(x=>[slug(x),x]))
  const atlas = new Map(base.map(f=>[f.id,{...f}]))
  const reviews = new Map(), additions = [], errors = []
  const safe = s=>typeof s==='string' && /^https:\/\/[\w.-]+\//.test(s) && !/[\s"'<>]/.test(s)
  const date = s=>/^20\d\d-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s
  const must = (ok,msg)=>{ if(!ok) throw Error(msg) }
  const check = (key,fn)=>{try{fn()}catch(e){errors.push(key+' • '+e.message)}}
  must(db?.version===1 && date(db.asOf) && Array.isArray(db.extra) && db.traces && db.reviews,'Invalid survey file')
  for (let x of db.extra) check(x?.name,()=>{
    must(((x.id && /^[a-z0-9-]+\/[a-z0-9-]+$/.test(x.id) && safe(x.u))||(!x.id&&/^https:\/\/www\.maxpreps\.com\/ca\/[a-z0-9-]+\/[a-z0-9-]+\/baseball\/$/.test(x.u))) && x.name && x.city,'invalid school')
    const id=slug(x)
    must(!teams.has(id),'duplicate school')
    for(const list of [x.f||[],x.p||[]]) must(Array.isArray(list) && list.every(row=>Array.isArray(row)&&row.length===3&&row.every(t=>typeof t==='string')),'bad game rows')
    const team={id:x.id,name:x.name,city:x.city,addr:x.addr||'',u:x.u,rec:false,f:x.f||[],p:x.p||[]}
    teams.set(id,team)
    additions.push(team)
  })
  for(const [id,row] of Object.entries(db.traces)) check(id,()=>{
    const [day,lat,lng,diamond,wall,type,note,url,venue,z=18] = row
    const [school,venueCode]=id.split("@")
    const team=teams.get(school)
    if(id!==school)must(/^[a-z0-9-]+$/.test(venueCode)&&venue&&id===school+"@"+venueCode,"secondary venue ID or name")
    must(team && date(day) && day<=db.asOf && typeof note==='string' && note.length && (!url||safe(url)),'school, date or source')
    must(Number.isFinite(lat)&&Number.isFinite(lng)&&lat>=32.4&&lat<=42.1&&lng>=-124.6&&lng<=-114&&[17,18,19].includes(z),'California location or zoom')
    must(Array.isArray(diamond)&&diamond.length===4&&Array.isArray(wall)&&wall.length%2===0&&wall.length<=600,'coordinate count')
    const [a,b,u,v]=diamond, corners=[a,b,a+u,b+v,a+u+v,b+v-u,a+v,b-u]
    must([...corners,...wall].every(x=>Number.isFinite(x)&&x>=0&&x<=448),'off image')
    must(['fence','partial','edge','shared'].includes(type) && (type==='shared'?wall.length===0:wall.length>=4),'wall type')
    const f=survey([id.split('/')[1],venue||team.name+' · Baseball',lat,lng,z,corners,wall,type,note,url||('survey.html#'+[lat,lng,z,id.split('/')[1]].join(','))])
    f.id=id; f.day=day
    must(Math.abs(Math.hypot(...f.bases[1])-90)<=5,'base spacing')
    must(f.path.every(p=>Math.hypot(...p)>120&&Math.hypot(...p)<575),'wall scale')
    const n=f.profile.filter(Boolean).length
    must(type==='shared'||(type==='partial'?n>0&&n<5:n===5),'wrong number of intersections')
    if(n){
      let path=f.path,i=0,j=path.length-1
      while(path[i]&&path[i][0]<path[i][1])i++
      while(path[j]&&path[j][0]>-path[j][1])j--
      let left=Math.round(f.profile[0]/Math.SQRT2),right=Math.round(f.profile[4]/Math.SQRT2)
      f.path=path.slice(i,j+1)
      if(left)f.path.unshift([-left,-left])
      if(right)f.path.push([right,-right])
      const angles=f.path.map(([x,y])=>Math.atan2(x,-y))
      must(f.path.length>=2 && angles.every((v,i)=>!i||v>=angles[i-1]-.025),'trace must run from left to right')
    }
    atlas.set(id,f)
  })
  for(const [id,r] of Object.entries(db.reviews)) check(id,()=>{
    const f=atlas.get(id)
    must((teams.has(id)||atlas.has(id)) && date(r.date) && r.date<=db.asOf && safe(r.source) && (!r.other||safe(r.other)) && typeof r.note==='string' && r.note.length,'bad review')
    must(['open','conflict','published','confirmed','open-field'].includes(r.kind),'review status')
    if(r.kind==='published'||r.kind==='confirmed'){
      must(f && f.type==='fence' && (!f.day||f.day<=r.date),'check current trace first')
      must(Array.isArray(r.feet)&&r.feet.length===5&&r.feet.some(Boolean)&&r.feet.every(v=>Number.isInteger(v)&&(!v||(v>=120&&v<=550))),'invalid published values')
      must(r.feet.every((v,i)=>!v||Math.abs(v-f.profile[i])<=20),'review conflicting trace')
      if(r.kind==='confirmed')must(r.feet.every(Boolean)&&r.other&&r.source!==r.other,'incomplete independent evidence')
      f.estimate=f.profile.slice()
      f.profile=f.profile.map((v,i)=>r.feet[i]||v)
    }else{
      must(!r.feet,'open reviews cannot replace measurements')
      if(r.kind==='open-field')must(f?.type==='shared'&&r.other&&r.source!==r.other&&(!f.day||f.day<=r.date),'verify absence of a playing fence')
    }
    reviews.set(id,r)
  })
  return {maps:[...atlas.values()],additions,reviews,errors,asOf:db.asOf}
}
if(typeof module!=='undefined')module.exports=compileAtlas
