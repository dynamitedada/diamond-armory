'use strict';
const fs=require('node:fs');
const {readDirectory,dates}=require('./baseballvision-teams.cjs');
const {scheduledGames,readers,packGames,refreshHistory}=require('./baseballvision-history.cjs');
const dayMs=86400000;

// Retain the last complete schedule if a division disappears during a refresh.
function completeSchedule(old,rows,day){
  const counts=new Map();
  for(const g of rows)counts.set(g.age,(counts.get(g.age)||0)+1);
  for(const g of old||[]){
    if(g.date<day)continue;
    if(!counts.get(g.age))return false;
    counts.set(g.age,counts.get(g.age)-1);
  }
  return rows.length>0;
}
async function update(input,data,day,mode,fetchGames=scheduledGames,sources=readers){
  const {events,parks}=input,now=Date.parse(day);
  if(data.version!==1||!data.events||!data.history||!Number.isFinite(now))throw Error('Invalid database');
  if(mode==='history'){
    data.history=await refreshHistory(input,data.history,day,dates,sources);
    return;
  }
  if(mode!=='live')throw Error('Invalid mode');
  const keys=Object.keys(events).filter(k=>{
    const e=events[k],d=dates(e);
    return sources[e.org]&&!e.cancelled&&d.end>=now&&d.start<=now+2*dayMs;
  });
  const priority=k=>JSON.stringify(data.events[k]?.groups||{}).match(/south bay curve[^"]*east/i)?0:1;
  keys.sort((a,b)=>priority(a)-priority(b)||dates(events[a]).start-dates(events[b]).start);
  let checks=0,ok=0;
  await Promise.all(Object.keys(sources).map(async org=>{
    for(const key of keys.filter(k=>events[k].org===org)){
      const event=events[key];
      const active=dates(event).start<=now;
      const row=data.events[key];
      checks++;
      try{
        const games=await fetchGames(key,event,parks,day,dates);
        if(completeSchedule(row?.schedule,games,day)){
          const target=row||(data.events[key]={date:null,state:'unavailable',groups:{},source:null});
          target.schedule=games;
          delete target.scheduleUnavailable;
        }
        ok++;
      }catch{console.warn('::warning::Keeping previous schedule for '+key)}
      if(active){
        checks++;
        try{
          const results=await sources[org](key,event,parks);
          const book=packGames(results.filter(g=>g.date<=day&&(g.sa>0||g.sb>0)),event,parks,dates);
          const previous=data.history[key];
          if(book.rows.length>=Math.max(1,previous?.rows.length||0))data.history[key]=book;
          ok++;
        }catch{console.warn('::warning::Keeping previous scores for '+key)}
      }
    }
  }));
  console.log(day,keys.length,'events,',ok,'of',checks,'checks completed');
  if(checks&&!ok)throw Error('All tournament sources unavailable');
}
async function main(){
  const folder='public/baseballvision/',file=folder+'teams.json';
  const input=readDirectory(fs.readFileSync(folder+'index.html','utf8').replace(/\r\n/g,'\n'));
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Los_Angeles'}).format(new Date());
  const before=JSON.stringify(data);
  await update(input,data,day,process.argv[2]);
  const after=JSON.stringify(data);
  if(before!==after)fs.writeFileSync(file,after+'\n');
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={update};
