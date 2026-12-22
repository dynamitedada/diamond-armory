// Run node verify.cjs in public/hsfieldvision, or import checkAtlas using CommonJS.
function checkAtlas(db, inv, schools, base, compileAtlas){
  const result=compileAtlas(db,schools,base)
  const {errors,maps,additions,reviews}=result
  const ids=new Map(), linked=new Set(), plotted=new Set(), check=(v,msg)=>{if(!v)errors.push(msg)}
  for(const x of [...schools,...additions]){
    const id=x.id||x.u.split('/').slice(4,6).join('/')
    check(!ids.has(id),'Duplicate team '+id)
    ids.set(id,x)
  }
  let done=0, unlinked=0, unverified=[], missing=[],sections=[], shared=0
  for(const [key,group] of Object.entries(inv.sections)){
    const names=new Set()
    let mapped=0,pending=0
    for(const [name,id] of group.entries){
      check(!names.has(name) && !!name,'Duplicate or blank name '+key+' '+name)
      names.add(name)
      if(!id){pending++;unlinked++;continue}
      check(ids.has(id) && !linked.has(id),'Bad team link '+id)
      linked.add(id)
      if(maps.some(x=>x.id===id))mapped++
      else missing.push(id)
    }
    if(group.reconciled){
      check(group.entries.length && !pending && group.sources.length && group.checked && group.evidence,'Incomplete roster signoff '+key)
      done++
    }
    sections.push([key,group.entries.length,mapped,pending])
  }
  for(let id of inv.unassigned){
    check(ids.has(id)&&!linked.has(id),'Bad unassigned ID '+id)
    linked.add(id)
  }
  for(let id of ids.keys())check(linked.has(id)||inv.otherPrograms.some(x=>x.id===id),'Missing from inventory '+id)
  let locations=[]
  for(const f of maps){
    const school=f.id.split('@')[0]
    if(school!==f.id)check(inv.secondaryVenues.some(v=>v.id===f.id&&v.source),'Missing secondary link '+f.id)
    check(ids.has(school)&&!plotted.has(f.id),'Invalid map '+f.id)
    plotted.add(f.id)
    const r=reviews.get(f.id)
    if(!['confirmed','open-field'].includes(r?.kind))unverified.push({id:f.id,status:r?.kind||f.type,checked:r?.date||'',priority:['partial','edge','shared'].includes(f.type)||r?.kind==='conflict'?0:1})
    let same=locations.find(x=>Math.hypot(f.H[0]-x.H[0],(f.H[1]-x.H[1])*.8)<.00012)
    if(same) {
      shared++
      check((inv.sharedVenues||[]).some(x=>x.teams.includes(f.id)&&x.teams.includes(same.id)&&x.source),'Check shared home plate '+f.id+' / '+same.id)
    }else locations.push(f)
  }
  unverified.sort((a,b)=>a.checked.localeCompare(b.checked)||a.priority-b.priority)
  for(const row of inv.secondaryVenues)check(!row.resolved||plotted.has(row.id),'Secondary venue not mapped '+row.id)
  const openOther=[...inv.secondaryVenues,...inv.exceptions,...inv.otherPrograms].filter(x=>!x.resolved||!x.source)
  const sectionsOK=['ss','la','sd','cs','ccs','ncs','ns','oak','sf','sjs'].every(k=>inv.sections[k]?.reconciled)
  const complete=!!(sectionsOK&&done===10&&!errors.length&&!unlinked&&!missing.length&&!unverified.length&&!inv.unassigned.length&&!openOther.length&&[...ids.keys()].every(id=>plotted.has(id))&&inv.stateAudit?.date&&inv.stateAudit?.sources?.length&&inv.stateAudit?.evidence)
  return {errors,programs:ids.size,maps:maps.length,uniquePlates:locations.length,shared,unlinked,sections,missing,unverified,complete}
}
if(typeof module!=='undefined')module.exports=checkAtlas
if(typeof require!=='undefined'&&require.main===module){
  const fs=require('node:fs')
  const data=name=>{let raw=fs.readFileSync(__dirname+'/'+name+'.js','utf8');return JSON.parse(raw.slice(raw.indexOf('[',raw.indexOf('const ')),raw.lastIndexOf(']')+1))}
  const compile=require('node:vm').runInNewContext(fs.readFileSync(__dirname+'/mapping.js','utf8')+'\ncompileAtlas')
  const result=checkAtlas(require('./mapping.json'),require('./inventory.json'),data('schools'),data('fields'),compile)
  console.log(JSON.stringify({...result,missing:result.missing.slice(0,16),unverified:result.unverified.slice(0,12)},null,2))
  if(result.errors.length)process.exitCode=1
}
