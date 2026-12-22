'use strict';
// Lossless, per-event string table. The game log is public data only.
// Each game is [date,time,division,stage,park,venue,field,teamA,teamB,runsA,runsB,source].
// All but the two scores and optional trailing USSSA team IDs are indexes into that event's strings.
function packGames(games,event,parks,dates) {
  const {start,end}=dates(event),sites=new Set(parks.map(p=>p.id));
  const strings=[],map=new Map(),seen=new Set(),rows=[];
  function index(s=''){if(!map.has(s)){map.set(s,strings.length);strings.push(s)}return map.get(s)}
  // Optional official team links indexed by division and name in this event's string table.
  const profiles={};
  function profile(division,name,path){
    if(!path||!(/^(?:\/baseball\/Teams\/Details\/\d+\/[\w-]+|Tournaments\/Teams\/Default\.aspx\?team=\d+)$/i.test(path)))return;
    const key=map.get(division)+':'+map.get(name);
    profiles[key]=key in profiles&&profiles[key]!==path?null:path;
  }
  const clock=s=>{const m=s.match(/^(\d{1,2}):(\d\d)\s*([AP])M$/i);return m?(+m[1]%12+(m[3].toUpperCase()==='P'?12:0))*60+Number(m[2]):1440};
  for(const g of games) {
    const {date,time,division,stage,park,venue,field,a,b,sa,sb,url}=g;
    if(![date,time,division,stage,park,venue,field,a,b].every(t=>typeof t==='string'&&t.length<=160&&!/[<>\r\n]/.test(t)))continue;
    if(!a||!b||a.toLowerCase()===b.toLowerCase()||!Number.isInteger(sa)||!Number.isInteger(sb)||Math.min(sa,sb)<0||Math.max(sa,sb)>99)continue;
    if(!(Date.parse(date)>=start&&Date.parse(date)<=end)||time&&clock(time)>=1440)continue;
    if(!/^https:\/\/(?:(?:www\.)?(?:usssa\.com|playncs\.com|perfectgame\.org)|engine\.usssa\.com)\//i.test(url)||url.length>500)continue;
    const id=JSON.stringify([date,time,division,...[a,b].sort(),Math.min(sa,sb),Math.max(sa,sb)]);
    if(seen.has(id))continue;
    seen.add(id);
    rows.push([...[date,time,division,stage,sites.has(park)?park:'',venue,field,a,b].map(index),sa,sb,index(url),...(g.aId&&g.bId?[Number(g.aId),Number(g.bId)]:[])]);
    profile(division,a,g.aPath);profile(division,b,g.bPath);
  }
  for(const key in profiles)if(!profiles[key])delete profiles[key];
  return {strings,rows,...(Object.keys(profiles).length?{profiles}:{})};
}
async function refreshHistory({events,parks},previous,day,dates,readers){
  const history={...previous},today=Date.parse(day);
  // Keep past results independent of future team registrations. Recheck the
  // last week's events for late scores. A failed fetch must not erase a log.
  await Promise.all(Object.entries(readers).map(async([org,read])=>{
    for(const [k,e] of Object.entries(events)){
      if(e.org!==org||e.cancelled||!/^[np]?\d+$/.test(k))continue;
      const age=(today-dates(e).end)/86400000;
      if(age<1||age>7)continue;
      try{
        const data=packGames(await read(k,e,parks),e,parks,dates);
        if(data.rows.length&&data.rows.length>=(history[k]?.rows.length||0))history[k]=data;
        console.log('Completed games',k,data.rows.length);
      }catch{console.warn('::warning::Could not refresh completed games for '+k)}
    }
  }));
  return Object.fromEntries(Object.keys(history).sort().map(k=>[k,history[k]]));
}
const usssaHistory=(()=>{
'use strict';

// Public USSSA Game Center schedules. The group menu supplies the division and
// bracket format, and the two schedule views supply the teams, field and clock.
// Dates are already in local park time. Ignore unplayed slots, forfeits,
// no-score, and coin-toss records just as the event's scorecards distinguish them.
async function usssaHistory(key,event,parks,scheduled=false) {
  if(!/^\d+$/.test(key) || event.org!=='USSSA') return [];
  const base='https://www.usssa.com/dotcom-api/events/'+key+'/';
  async function schedule(path,body) {
    const options=body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {};
    const res=await fetch(base+path,{...options,signal:AbortSignal.timeout(30000)});
    if(!res.ok) throw Error('USSSA '+key+' '+path+' HTTP '+res.status);
    return res.json();
  }
  const [{gameCenterMenu},{venues}]=await Promise.all([schedule('game-center'),schedule('venues')]);
  if(!Array.isArray(gameCenterMenu) || !Array.isArray(venues)) throw Error('Missing USSSA event data '+key);
  const local=parks.filter(p=>p.games?.[key]);
  const clean=s=>String(s??'').replace(/\s+/g,' ').trim();
  const norm=s=>clean(s).toLowerCase().replace(/\bbld\b/g,'big league dreams').replace(/\bcity park\b/g,'park').replace(/[^a-z0-9]/g,'');
  const locations=new Map();
  for(const v of venues) {
    const venue=clean(v.ParkName);
    const matches=local.filter(p=>[norm(p.name),norm(p.name+' '+p.city)].includes(norm(venue)));
    locations.set(+v.ID,{venue,park:matches.length===1?matches[0].id:''});
  }
  function round(option,game) {
    if(!option) return 'Bracket play';
    const name=clean(option.bracket_name || option.name);
    const flight=name.match(/\b(Gold|Silver|Bronze|Copper|Consolation)\b/i)?.[1]
      || name.match(/^(Open|A{1,3}(?:\/A{1,3})?)\s+Bracket$/i)?.[1] || '';
    const prefix=flight ? flight+' ':'';
    if(/\bplay[- ]?in\b/i.test(name)) return prefix+'play-in';
    // USSSA SE-N uses sequential game numbers within each flight. In a
    // six-team flight #1–2 are quarterfinals, #3–4 semifinals and #5 the final.
    const size=Number(option.format?.match(/^SE-(\d+)$/i)?.[1]);
    const n=Number(game.gameNumber);
    if(size>n && n>0) {
      const level=Math.floor(Math.log2(size-n));
      const label=['final','semifinal','quarterfinal'][level] || 'round of '+(2**(level+1));
      return prefix ? prefix+label : label[0].toUpperCase()+label.slice(1);
    }
    return prefix ? prefix+'bracket' : 'Bracket play';
  }
  const seen=new Map();
  function add(g,d,stage) {
    if(scheduled){
      if(g.cancelled||g.canceled||g.isCancelled||g.isCanceled||g.forfeit||/cancel|postpon|forfeit|rainout/i.test(String(g.gameStatus)+' '+g.status))return;
    }else if(![1,5,8].includes(g.gameType))return;
    const id=g.GameId??g.gameID;
    const a=clean(g.winningTeam??g.winningTeamName),b=clean(g.losingTeam??g.losingTeamName);
    const aId=g.winningTeamID,bId=g.losingTeamID,sa=g.winnersScore,sb=g.losersScore;
    const clock=g.the_datetime?.match(/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)/);
    if(!clock || !a || !b || aId===bId || ![id,aId,bId].every(n=>Number.isSafeInteger(n)&&n>0)
      || !scheduled && ![sa,sb].every(n=>Number.isInteger(n)&&n>=0)) return;
    const [,date,hour,minute]=clock;
    const time=(+hour%12||12)+':'+minute+(+hour<12?' AM':' PM');
    const division=clean(d.age+'U '+d.Class).replace(/^(\d+U) (Major|AAA|AA|Open) \1 /i,'$1 $2 ');
    const raw=clean(g.fieldName);
    const {venue,park}=locations.get(+g.venueID)||locations.get(+g.parkID)||{venue:'',park:''};
    const field=venue && raw.toLowerCase().startsWith(venue.toLowerCase())
      ? raw.slice(venue.length).replace(/^\s*-?\s*/,'') : raw;
    const url='https://www.usssa.com/events/'+key+'/game/'+id;
    seen.set(id,{stamp:clock[0],row:{date,time,division,stage,park,venue,field,a,b,aId,bId,sa,sb,url}});
  }
  const jobs=[];
  for(const d of gameCenterMenu.flatMap(m=>m.ageClasses)) {
    const divisionID=String(d.divisionID);
    if(!/^\d+$/.test(divisionID)) throw Error('Invalid USSSA division '+key);
    for(const o of d.options.filter(o=>o.bracketNotPool===0 && /^\d+$/.test(o.optionID))) {
      jobs.push(async()=>{
        const data=await schedule('game-center/schedule',{divisionID,bnp:String(o.bracketNotPool),bf:String(o.bracketFlight),option:o.optionID,isWinner:String(o.isWinner)});
        if(data.released===false||scheduled&&!Array.isArray(data.pools)) return;
        for(const pool of data.pools) for(const g of pool.schedules) add(g,d,'Pool play');
      });
    }
    const brackets=d.options.filter(o=>o.bracketNotPool===1);
    if(brackets.length) jobs.push(async()=>{
      const {bracketGames,released}=await schedule('game-center/bracket-schedule?divisionId='+divisionID);
      if(scheduled&&(released===false||!Array.isArray(bracketGames)))return;
      for(const g of bracketGames) if(String(g.divisionID)===divisionID) {
        const flight=brackets.find(o=>o.bracketFlight===g.newBracketNumber);
        add(g,d,round(flight,g));
      }
    });
  }
  // Bounded concurrency avoids bursts even for tournaments with many divisions.
  await Promise.all(Array.from({length:3},async()=>{while(jobs.length) await jobs.shift()();}));
  return [...seen.values()].sort((a,b)=>a.stamp.localeCompare(b.stamp)||a.row.url.localeCompare(b.row.url)).map(x=>x.row);
}
return usssaHistory;
})();

const pgHistory=(()=>{
'use strict';
// Public Perfect Game schedules, one date per page. Only collect completed team scores.
function pgText(s='') {
  return s.replace(/<[^>]*>/g,' ').replace(/&#(x[0-9a-f]+|\d+);/gi,(_,n)=>String.fromCodePoint(parseInt(n.replace(/^x/i,''),/^x/i.test(n)?16:10)))
    .replace(/&(nbsp|amp|apos|quot|rsquo|lsquo|ndash|mdash);/g,(_,n)=>({nbsp:' ',amp:'&',apos:"'",quot:'"',rsquo:'’',lsquo:'‘',ndash:'–',mdash:'—'})[n]).replace(/\s+/g,' ').trim();
}
function pgDate(raw) {
  const parts=raw?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return parts ? parts[3]+'-'+parts[1].padStart(2,'0')+'-'+parts[2].padStart(2,'0') : '';
}
function pgCards(html,key,event,parks,url,scheduled) {
  const date=pgDate(html.match(/TS1_lblScheduleDate"[^>]*>([\d/]+)</)?.[1]);
  if (!date || date!==pgDate(new URL(url).searchParams.get('Date'))) return [];
  const local=parks.filter(p=>p.games?.[key]);
  const norm=s=>s.toLowerCase().replace(/\bhigh school\b/g,'hs').replace(/\bparkway\b/g,'pkwy').replace(/\bassocation\b/g,'association').replace(/[^a-z0-9]/g,'');
  const div=html.match(new RegExp('data-age="([^"]*)" data-division="([^"]*)" href="/Events/TournamentSchedule.aspx\\?event='+key.slice(1)+'"'));
  const division=[div?.[1] || event.name.match(/\b\d{1,2}U\b/i)?.[0],div?.[2] || event.name.match(/\(([^)]+)\)$/)?.[1]].filter(Boolean).join(' ') || event.name.match(/\b(Sophomore|Underclass)\b/i)?.[0] || '';
  const games=[];
  for (const card of html.split(/TS1_repSchedule_lblGameNumber_\d+"/).slice(1)) {
    const read=id=>pgText(card.match(new RegExp('TS1_repSchedule_'+id+'_\\d+"[^>]*>([\\s\\S]*?)</(?:div|span|a)>'))?.[1]);
    const status=read('lblGameStatusOut');
    // PG games without DiamondKast omit the live-status widget. Both score panels
    // below must still be final, never the in-progress EOS score panels.
    if((scheduled ? /cancel|postpon|delayed|forfeit/i.test(status) : status && !/^Final\b/i.test(status)) || /_lblGameStatusIn_|_lblDelayed_|forfeit|cancelled|canceled/i.test(card)) continue;
    const a=read('hlVisitorTeamName'), b=read('hlHomeTeam'), sa=read('pnlVisitorPGScore'), sb=read('pnlHomeScoreFinal');
    if(!a || !b || a===b || (!scheduled && ((sa==="0" && sb==="0") || !/^\d+$/.test(sa) || !/^\d+$/.test(sb))) || [a,b].some(t=>/^(?:TBD|Winner of|Loser of)\b/i.test(t))) continue;
    const venue=read('hlBallPark'),field=pgText(card.match(/<div>\s*([^<>]+?)\s*@\s*<a id="[^"]+_hlBallPark_\d+"/)?.[1]);
    let hits=local.filter(p=>norm(p.name)===norm(venue));
    if(!hits.length && venue) {
      const address=norm(card.match(/_hlBallPark_\d+"[^>]+maps\?q=([^"]+)/)?.[1] || '');
      const sameAddress=p=>p.addr && p.state && norm(p.addr).length>5 && address.startsWith(norm(p.addr)) && address.endsWith(norm(p.state));
      hits=local.filter(sameAddress);
      if(!hits.length) hits=parks.filter(p=>norm(p.name)===norm(venue) && sameAddress(p));
    }
    const park=hits.length===1?hits[0].id:'';
    const round=read('lblPool'),stage=/^[A-Z]{1,3}\d?$/.test(round)?'Pool '+round:round;
    const time=read('lblGameTime').match(/\b\d{1,2}:\d{2}\s*[AP]M\b/i)?.[0]||'';
    const teamPath=id=>card.match(new RegExp('TS1_repSchedule_'+id+'_\\d+"[^>]*href="([^"]+)"','i'))?.[1];
    games.push({aPath:teamPath('hlVisitorTeamName'),bPath:teamPath('hlHomeTeam'),date,time,division,stage,park,venue,field,a,b,sa:+sa,sb:+sb,url});
  }
  return games;
}
async function pgHistory(key,event,parks,scheduled=false) {
  if(!/^p\d+$/.test(key) || event.org!=='Perfect Game') return [];
  const start=event.date.match(/^([A-Za-z]{3})\s+(\d{1,2})/);
  if(!start) return [];
  const month='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(start[1])+1;
  if(!month) return [];
  const dates=new Set([month+'/'+Number(start[2])+'/'+(event.year||2026)]);
  const games=[];
  for(const date of dates) {
    const url='https://www.perfectgame.org/Events/TournamentSchedule.aspx?event='+key.slice(1)+'&Date='+date;
    const response=await fetch(url,{signal:AbortSignal.timeout(30000)});
    if(!response.ok) throw new Error('PG '+key+' '+response.status+' on '+date);
    const html=await response.text();
    if(!html.includes('TS1_lblScheduleDate')) {
      if(/does not exist or is not ready to be published|schedule is not available/i.test(html)) return [];
      throw new Error('PG '+key+' schedule unavailable on '+date);
    }
    for(const m of html.matchAll(/TS1_repDates_hfDate_\d+" value="([\d/]+)"/g)) {
      if(pgDate(m[1]) && dates.size<30) dates.add(m[1]);
    }
    games.push(...pgCards(html,key,event,parks,url,scheduled));
  }
  return games.sort((a,b)=>a.date.localeCompare(b.date));
}
return pgHistory;
})();

const ncsHistory=(()=>{
'use strict';

// NCS puts divisional games and bracket results on separate public pages.
// Read the results tables only. Do not index rosters or the graphical bracket
// (which repeats the same games). A published matchup alone is not a result.
const NCS_ORIGIN='https://playncs.com';

function plain(fragment){
  const named={amp:'&',apos:"'",quot:'"',nbsp:' ',ndash:'–',mdash:'—',rsquo:'’',lsquo:'‘'};
  return fragment.replace(/<[^>]+>/g,' ').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi,(raw,code)=>{
    if(code[0]!=='#')return named[code.toLowerCase()]||raw;
    const n=Number(code.slice(1).replace(/^x/i,'0x'));
    return n>=0&&n<=0x10ffff ? String.fromCodePoint(n) : '';
  }).replace(/\s+/g,' ').trim();
}
function norm(s){return s.normalize('NFD').toLowerCase().replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim()}

function eventDays(event){
  const m=event.date?.match(/^([A-Za-z]{3})\s+(\d{1,2})(?:\s*[-–]\s*(?:([A-Za-z]{3})\s+)?(\d{1,2}))?$/);
  if(!m)return [];
  const year=Number(event.year||2026);
  const first=Date.parse(m[1]+' '+m[2]+', '+year+' UTC');
  let last=Date.parse((m[3]||m[1])+' '+(m[4]||m[2])+', '+year+' UTC');
  if(last<first&&m[3])last=Date.parse(m[3]+' '+m[4]+', '+(year+1)+' UTC');
  if(!Number.isFinite(first+last)||last<first||last-first>31*86400000)return [];
  const days=[];
  for(let t=first;t<=last;t+=86400000)days.push(new Date(t));
  return days;
}

function assignment(cell,sites){
  const found=cell.match(/href="\/baseball\/Sites\/Details\/\d+\/([^"]+)"[^>]*>\s*<span[^>]*>([^<]+)</i);
  if(!found)return {park:'',venue:'',field:''};
  const slug=norm(found[1]), words=plain(found[2]).split(' ');
  const end=words.findIndex((_,i)=>norm(words.slice(0,i+1).join(' '))===slug);
  if(end<0)return {park:'',venue:words.join(' '),field:''};
  const matches=sites.filter(site=>site.names.includes(slug));
  const venue=words.slice(0,end+1).join(' '), field=words.slice(end+1).join(' ');
  return {park:matches.length===1?matches[0].id:'',venue,field:/\b(tba|tbd|unknown)\b/i.test(field)?'':field};
}

function ncsRows(html,url,days,sites,scheduled){
  const src=new URL(url), division=src.searchParams.get('division');
  const bracket=src.pathname.includes('/Bracket/');
  const body=html.split('id="event-details-schedule-body"')[1]||'';
  const games=[];
  // On week-long events the graphical bracket can disambiguate two Sundays.
  // Use this only if all bracket games show the same calendar day.
  const bracketDates=new Set();
  if(bracket&&days.length>7){
    for(const [,m,d] of body.matchAll(/<div class="date-time">[^|]*\|\s*(\d{1,2})\/(\d{1,2})\s*\|/g))bracketDates.add(Number(m)+'/'+Number(d));
  }
  let stage=bracket?'Bracket':'Pool play';
  for(const [block] of body.matchAll(/<h4\b[^>]*>[\s\S]*?<\/h4>|<table\b[^>]*>[\s\S]*?<\/table>/gi)){
    if(/^<h4/i.test(block)){
      if(bracket)stage=/consolation/i.test(plain(block))?'Consolation':'Bracket';
      continue;
    }
    for(const [row] of block.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)){
      if(/\bcancell?ed\b|postponed|rain(?:ed)? out|forfeit/i.test(row))continue;
      const cells=[...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m=>m[1]);
      if(cells.length!==6)continue;
      const score=plain(cells[4]).match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
      if(!scheduled&&(!score||(+score[1]===0&&+score[2]===0)))continue;
      const teams=[cells[3],cells[5]].map(c=>plain(c.match(/href="\/baseball\/Teams\/Details\/\d+\/[^"]*"[^>]*>([\s\S]*?)<\/a>/i)?.[1]||''));
      let pending='';
      if(scheduled&&bracket&&teams.filter(Boolean).length===1){
        const other=plain(cells[teams[0]?5:3]);
        if(!/^(?:Winner|Loser) of Game #?\d+$/i.test(other))continue;
        pending=other;
        if(!teams[0])teams.reverse();
        teams[1]=pending;
      }
      if(teams.some(t=>!t||t.length>140||/[<>|]/.test(t))||norm(teams[0])===norm(teams[1]))continue;
      const clock=plain(cells[1]).match(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)(?:\s+(\d{1,2})\/(\d{1,2}))?\s+((?:1[012]|0?[1-9]):[0-5]\d [AP]M)$/);
      if(!clock)continue;
      // A weekday can occur twice in a long event. Require an unambiguous date.
      let dates=days.filter(d=>d.toUTCString().startsWith(clock[1])&&(!clock[2]||(d.getUTCMonth()+1===+clock[2]&&d.getUTCDate()===+clock[3])));
      if(dates.length>1&&bracketDates.size===1)dates=dates.filter(d=>bracketDates.has((d.getUTCMonth()+1)+'/'+d.getUTCDate()));
      if(dates.length!==1)continue;
      const location=assignment(cells[2],sites);
      if(/will be on|rescheduled|moved to/i.test(location.venue))continue;
      if(/^(tba|tbd|unknown)$/i.test(location.venue))location.venue=location.field=location.park='';
      const date=dates[0].toISOString().slice(0,10),time=clock[4];
      const teamPath=cell=>cell.match(/href="(\/baseball\/Teams\/Details\/\d+\/[^"]+)"/i)?.[1];
      games.push({aPath:teamPath(cells[3]),bPath:teamPath(cells[5]),date,time,division,stage,pending,...location,a:teams[0],b:teams[1],sa:+score?.[1],sb:+score?.[2],url});
    }
  }
  return games;
}

async function page(url){
  const response=await fetch(url,{signal:AbortSignal.timeout(25000),redirect:'error'});
  if(!response.ok)throw Error('NCS '+response.status+' at '+url);
  return response.text();
}

async function ncsHistory(key,event,parks,load=page,scheduled=false){
  if(!/^n\d+$/.test(key)||event.org!=='NCS'||/cancell?ed/i.test(event.name))return [];
  const root=new URL(event.url);
  if(root.origin!==NCS_ORIGIN||!root.pathname.startsWith('/baseball/Events/Locations/'+key.slice(1)+'/'))return [];
  root.pathname=root.pathname.replace('/Locations/','/Schedule/');
  const sites=parks.filter(p=>p.games?.[key]).map(p=>({id:p.id,names:[p.name,p.name+" "+p.city,p.id.replace(/^[a-z]{2}-/,''),...String(p.aliases||'').split('·')].map(norm).filter(Boolean)}));
  const days=eventDays(event);
  if(!days.length)return [];
  function links(html,path){
    const links=new Map();
    for(const [,href] of html.matchAll(/href="(\/baseball\/Events\/(?:Schedule|Bracket)\/[^"]+\?division=[^"]+)"/gi)){
      const u=new URL(href.replace(/&amp;/g,'&'),root);
      const div=u.searchParams.get('division');
      if(u.origin===NCS_ORIGIN&&u.pathname===path&&div&&div.length<=80)links.set(div,u.href);
    }
    return links;
  }
  const main=await load(root.href),games=[];
  for(const [division,url] of links(main,root.pathname)){
    const html=await load(url);
    games.push(...ncsRows(html,url,days,sites,scheduled));
    const bracket=links(html,root.pathname.replace('/Schedule/','/Bracket/')).get(division);
    if(bracket)games.push(...ncsRows(await load(bracket),bracket,days,sites,scheduled));
  }
  function minutes(time){const [,h,m,ap]=time.match(/^(\d+):(\d+) (AM|PM)$/);return (+h%12+(ap==='PM'?12:0))*60 + +m}
  const unique=new Map(games.map(g=>[JSON.stringify([g.date,g.time,g.division,g.a,g.b,g.sa,g.sb]),g]));
  const ordered=[...unique.values()].sort((a,b)=>a.date.localeCompare(b.date)||minutes(a.time)-minutes(b.time));
  // Some sources give a team two scored games at the same time. Keep the
  // results and fields in posted order, but suppress the conflicting times.
  const slots=new Map(),conflicting=new Set();
  for(const g of ordered){
    for(const team of (g.pending?[g.a]:[g.a,g.b])){
      const slot=JSON.stringify([g.date,g.time,g.division,norm(team)]);
      if(slots.has(slot)){conflicting.add(slots.get(slot));conflicting.add(g)}
      slots.set(slot,g);
    }
  }
  for(const g of conflicting)g.time='';
  return ordered;
}

return ncsHistory;
})();

const readers={USSSA:usssaHistory,'Perfect Game':pgHistory,NCS:ncsHistory};
module.exports={packGames,refreshHistory,readers};

// Schedules are independent of final scores and registration totals.
async function scheduledGames(key,event,parks,day,dates){
  const read=readers[event.org];
  const games=await (event.org==='NCS'?read(key,event,parks,undefined,true):read(key,event,parks,true));
  const {start,end}=dates(event),slots=new Map(),clashes=new Set(),out=new Map();
  const norm=s=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
  for(const {date,time,division,a,b,venue,field,park,url,stage,pending} of games){
    const age=Number(division.match(/\b(\d{1,2})\s*(?:u\b|&\s*under)/i)?.[1]);
    if(!age||age>19||!(Date.parse(date)>=Math.max(start,Date.parse(day))&&Date.parse(date)<=end))continue;
    if(!/^(?:0?[1-9]|1[012]):[0-5]\d\s*[AP]M$/i.test(time)||!/^https:\/\/(?:www\.)?(?:usssa\.com|perfectgame\.org|playncs\.com)\//i.test(url))continue;
    if(!(pending?[a,venue,field]:[a,b,venue,field]).every(v=>v&&v.length<=140&&!/[<>@|\r\n]|\b(tbd|tba|unknown|bye|withdrawn|waitlisted|cancelled|winner of|loser of)\b/i.test(v))||norm(a)===norm(b))continue;
    const clock=time.toUpperCase().replace(/\s*([AP]M)$/,' $1').replace(/^0/,'');
    const id=JSON.stringify([date,clock,age,...[norm(a),norm(b)].sort(),venue,field]);
    if(out.has(id))continue;
    for(const team of (pending?[a]:[a,b])){
      const slot=JSON.stringify([date,clock,age,norm(team)]);
      if(slots.has(slot)){clashes.add(id);clashes.add(slots.get(slot))}
      slots.set(slot,id);
    }
    out.set(id,{date,time:clock,age,a,b:pending?'':b,venue,field,park,url,...(pending?{opponentSlot:pending}:{}),...(/bracket|consolation/i.test(stage)||url.includes('/Bracket/')?{bracket:true}:{})});
  }
  return [...out].filter(([id])=>!clashes.has(id)).map(([,g])=>g);
}
module.exports.scheduledGames=scheduledGames;
