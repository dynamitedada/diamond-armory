'use strict';

const collectOther=(()=>{


// Public event team names only. Never use coach, roster or player columns.
// Reject partial pages so the caller can retain the previous good snapshot.
function nameOf(fragment) {
  const entities = {amp:'&',quot:'"',apos:"'",nbsp:' ',lt:'<',gt:'>',rsquo:'’',lsquo:'‘',ndash:'–',mdash:'—'};
  const text = fragment.replace(/<[^>]*>/g, '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (raw, code) =>
    code.startsWith('#') ? String.fromCodePoint(parseInt(code.slice(/^#x/i.test(code) ? 2 : 1), /^#x/i.test(code) ? 16 : 10))
      : entities[code.toLowerCase()] ?? raw
  ).replace(/\s+/g, ' ').trim();
  if (!text || text.length > 140 || /[<>|\u0000-\u001f]/.test(text)) throw Error('Unexpected team name format');
  return text;
}

function parseNCS(html, add) {
  const blocks = html.split(/<div class="division">/i).slice(1);
  let checked = 0;
  for (const block of blocks) {
    const count = block.match(/<div class="registered">\s*<div>\s*(\d+)\s+Teams? Registered/i);
    const closed = /<div class="registered">\s*<div[^>]*>\s*(?:closed|full|sold out)\s*<\/div>/i.test(block);
    if (!count && !closed) continue;
    const header = block.split('</div>', 1)[0];
    const age = header.match(/\b(\d{1,2})\s*U\b/i)?.[1];
    const table = block.match(/<div class="teams">[\s\S]*?<table\b[^>]*>([\s\S]*?)<\/table>/i)?.[1];
    if (!table && (!count || +count[1])) throw Error('Missing NCS team table');
    let rows = 0;
    for (const [row] of (table || '').matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
      const name = row.match(/<a\b[^>]*href="(?:https:\/\/(?:www\.)?playncs\.com)?\/baseball\/Teams\/Details\/\d+[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
      if (!name) continue;
      rows++;
      if (/\b(?:wait[\s-]?list(?:ed)?|pending|withdrawn|declined|cancelled|canceled)\b/i.test(row.replace(name[0], ''))) continue;
      add(age || row.match(/<td[^>]*>\s*(\d{1,2})U\b/i)?.[1], name[1]);
    }
    if (count ? rows !== +count[1] : (!rows || rows !== (table.match(/\/baseball\/Teams\/Details\/\d+/gi) || []).length)) throw Error('Incomplete NCS division');
    checked++;
  }
  if (!checked || checked !== (html.match(/<div class="registered">/gi) || []).length) throw Error('Incomplete NCS event');
}

function parsePG(html, id, event, add) {
  const total = html.match(/href="TournamentTeams\.aspx\?event=(\d+)"[^>]*>\s*(\d+)\s+Teams?\s*<\/a>/i);
  if (!total || total[1] !== id) throw Error('Missing Perfect Game registration count');
  if (+total[2] === 0 && !/No Teams Yet for This Event/i.test(html)) throw Error('Cannot verify empty Perfect Game event');
  let seen = 0, inviteOnlyCount = 0;
  const age = event.name.match(/\b(\d{1,2})U\b/i)?.[1];
  for (const [row, type] of html.matchAll(/<tr\b[^>]*id="[^"]*_rg(AcceptedTeams|Teams)_ctl00__\d+"[^>]*>[\s\S]*?<\/tr>/gi)) {
    const name = row.match(/<a\b[^>]*id="[^"]*_hlTeams"[^>]*>([\s\S]*?)<\/a>/i);
    if (!name) continue;
    seen++;
    // PG describes Accepted Teams as approved invitations only.
    if (type === 'AcceptedTeams') { inviteOnlyCount++; continue; }
    const classification = row.match(/_lblClassifications"[^>]*>\s*(\d{1,2})/i)?.[1];
    add(age || classification, name[1]);
  }
  if (seen !== +total[2]) throw Error('Incomplete Perfect Game team list');
  return inviteOnlyCount;
}

return  async function collect(key, event) {
  const pg = event.org === 'Perfect Game', id = String(key).slice(1);
  const url = new URL(event.url);
  if (!/^\d+$/.test(id) || url.protocol !== 'https:' || url.username || url.password || url.port) throw Error('Invalid event URL');
  if (pg && /^(www\.)?perfectgame\.org$/.test(url.hostname) && /^\/Events\/Locations\.aspx$/i.test(url.pathname) && url.searchParams.get('event') === id) {
    url.pathname = '/Events/TournamentTeams.aspx';
  } else if (event.org === 'NCS' && /^(www\.)?playncs\.com$/.test(url.hostname) && url.pathname.startsWith('/baseball/Events/Locations/' + id + '/')) {
    url.pathname = url.pathname.replace('/Locations/', '/WhosComing/');
  } else throw Error('Unsupported team list URL');
  const source = url.href;
  const res = await fetch(source, {signal:AbortSignal.timeout(30000),redirect:'error'});
  if (!res.ok) throw Error('Team list HTTP ' + res.status);
  const html = await res.text();
  if (!/<\/html>/i.test(html)) throw Error('Truncated team list');
  const groups = {};
  function add(age, raw) {
    const team = nameOf(raw), bucket = (groups[+age >= 5 && +age <= 19 ? +age : 0] ||= []);
    if (!bucket.includes(team)) bucket.push(team);
  }
  const inviteOnlyCount = pg ? parsePG(html, id, event, add) : parseNCS(html, add);
  return {groups, source, ...(!Object.keys(groups).length && {empty:true}), ...(inviteOnlyCount && {inviteOnlyCount})};
};


})();

const collectUSSSA=(()=>{


// Collect only team names and age groups from the public USSSA Who's Coming page.
// The page populates its list after JavaScript runs. Do not infer approval from
// mere presence in this list, since some tournament directors leave status blank.
function readRows() {
  const rows = [];
  let division = 0, code = '';
  for (const item of document.querySelectorAll('#main-content h4, #main-content li a[href^="/teams/"]')) {
    if (item.tagName === 'H4') {
      code = item.textContent.trim().toLowerCase().replace(/\s*&\s*under\s*|\s*u\s+/,'').replace('major','Maj').replace('open','Op').replace(/[-\s]/g,'').replace(/a+$/,t=>t.toUpperCase());
      division = Number(item.textContent.match(/^\s*(\d{1,2})\s*(?:&\s*Under|U\b)/i)?.[1] || 0);
      continue;
    }
    if (!/^\/teams\/\d+\/?$/.test(item.getAttribute('href')) || !item.getClientRects().length) continue;
    const fields = item.closest('li').innerText.split('\n');
    const age = division || Number(fields[0].match(/^\s*(\d{1,2})\s*U/i)?.[1] || 0);
    rows.push([age, item.innerText.trim(), fields[3],code,Number(item.getAttribute('href').split('/')[2])]);
  }
  return rows;
}

// Check completeness against the per-division totals in the same organizer
// document. Decline to replace the previous snapshot on any mismatch.
function entryCount(html, key) {
  const totals = new Map();
  const divisions = html.replaceAll('\\"', '"').matchAll(
    /\{"id":(\d+),"name":"[^"]{1,140}","divisionIdentifier":[^{}]{0,2500}?"teamsEnteredCount":(\d+),[^{}]{0,2500}?"eventId":(\d+)\}/g
  );
  for (const [, id, count, eventId] of divisions) {
    if (eventId === String(key)) totals.set(id, Number(count));
  }
  if (!totals.size) throw new Error('Missing USSSA division counts');
  return [...totals.values()].reduce((sum, n) => sum + n, 0);
}

function normalizeRows(rows, expected, source, track) {
  // Some events display pending entries but advertise only their approved total.
  const pending=track?rows.filter(r=>r[2]==='Pending').length:0;
  const approved=rows.filter(r=>r[2]==='Approved').length;
  const registrations=[],teamIds={};
  if (rows.length !== expected && !(pending && approved===expected && approved+pending===rows.length)) throw new Error('Incomplete USSSA team listing');
  const groups = {};
  for (const [age, name, status, code, teamId] of rows) {
    if (/\b(?:withdrawn|removed|declined|cancelled|canceled|rejected|invited|invitation[ -]only|wait(?:ing)?[ -]?list(?:ed)?)\b/i.test(status || '')) continue;
    if (!Number.isInteger(age) || age < 4 || age > 19 || !name || name.length > 120 || /[<>|\r\n]/.test(name)) {
      throw new Error('Unrecognized USSSA team or age');
    }
    if(track){
      if(!/^\d{1,2}(?:Maj(?:60\/90)?|A{1,3}|Op)$/.test(code)||!Number.isSafeInteger(teamId))throw Error('Invalid USSSA division');
      registrations.push([age,name,code,['Pending','Approved'].includes(status)?status:'Listed',teamId]);
    }
    // Keep the public team link ID for matching scores. Names and age alone
    // can refer to different clubs or seasons. Never guess between two IDs.
    if(!track&&Number.isSafeInteger(teamId)&&teamId>0){
      const key=age+':'+name;
      teamIds[key]=Object.hasOwn(teamIds,key)&&teamIds[key]!==teamId?null:teamId;
    }
    const names = groups[age] ||= [];
    if (!names.includes(name)) names.push(name);
  }
  if (!Object.keys(groups).length && expected) throw new Error('No eligible USSSA listings');
  return rows.length ? {groups, source,...(track?{registrations}:{teamIds})} : {groups, source, empty:true};
}

return  async function collectUSSSA(key, event, sharedBrowser) {
  if (!/^\d{4,10}$/.test(String(key)) || event?.org !== 'USSSA') throw new Error('Invalid USSSA event');
  const source = 'https://www.usssa.com/events/' + key + '/whos-coming';
  const browser = sharedBrowser || await require('playwright').chromium.launch({headless:true});
  let context;
  try {
    context = await browser.newContext({viewport:{width:1440, height:900}, acceptDownloads:false});
    const page = await context.newPage();
    const response = await page.goto(source, {waitUntil:'domcontentloaded', timeout:45000});
    if (!response?.ok() || page.url().split(/[?#]/)[0].replace(/\/$/, '') !== source) {
      throw new Error('USSSA listing unavailable');
    }
    const expected = entryCount(await response.text(), key);
    await page.locator('#main-content h3').filter({hasText:/Who.s Coming/i}).first().waitFor({state:'visible', timeout:25000});
    if (expected || event.trackClasses) {
      await page.waitForFunction(
        n => document.querySelectorAll('#main-content li a[href^="/teams/"]').length >= Math.max(n,1),
        expected, {timeout:25000}
      );
    } else {
      await page.locator('#main-content').getByText(/no teams (?:have |are )?(?:registered|entered|listed|available|signed up)/i)
        .first().waitFor({state:'visible', timeout:12000});
    }
    const result=normalizeRows(await page.evaluate(readRows), expected, source, event.trackClasses);
    if(event.trackClasses){
      try{
        const venueURL=source.replace('/whos-coming','/venues');
        const vr=await page.goto(venueURL,{waitUntil:'domcontentloaded',timeout:35000});
        if(!vr?.ok()||page.url()!==venueURL)throw Error('Venue page unavailable');
        await page.locator('#main-content li h3').first().waitFor({state:'visible',timeout:20000});
        const list=await page.evaluate(()=>Array.from(document.querySelectorAll('#main-content li h3')).map(el=>[
          el.textContent.trim(),Array.from(el.closest('li').querySelectorAll('li'),li=>li.textContent.trim())
        ]));
        const codes={};
        for(const [name,tags] of list){
          const known=Object.keys(event.venueClasses).find(n=>n.toLowerCase()===name.toLowerCase());
          if(!known||tags.some(t=>!/^\d{1,2}[A-Za-z0-9/]{1,12}$/.test(t)))throw Error('Review USSSA venue changes');
          codes[known]=tags;
        }
        if(Object.keys(codes).length!==Object.keys(event.venueClasses).length||!Object.values(codes).flat().length)throw Error('Incomplete venue list');
        result.venueClasses=codes;
      }catch{result.venueReview=true;console.warn('::warning::Check venue assignments for '+key)}
    }
    return result;
  } finally {
    if (context) await context.close().catch(() => {});
    if (!sharedBrowser) await browser.close();
  }
};


})();

const collectSchedules=(()=>{

// Only named, two-team games on the organizer's schedule count. Never infer a diamond from a venue alone.
const plain = text => text.replace(/<[^>]+>/g,' ').replace(/&amp;/gi,'&').replace(/&#(?:39|x27);|&apos;/gi,"'").replace(/&quot;/gi,'"').replace(/&nbsp;/gi,' ').replace(/\s+/g,' ').trim();
const norm = s => plain(s).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
async function page(url) {
  const response = await fetch(url, {signal:AbortSignal.timeout(15000),redirect:'error'});
  if(!response.ok) throw Error('NCS schedule status '+response.status);
  return response.text();
}
return async function(key,event,groups,parks){
  if(event.org!=='NCS'||!/^n\d+$/.test(key)||!Object.keys(groups).length)return [];
  const url=new URL(event.url);
  if(url.origin!=='https://playncs.com'||!url.pathname.startsWith('/baseball/Events/Locations/'+key.slice(1)+'/'))return [];
  url.pathname=url.pathname.replace('/Locations/','/Schedule/');
  const sites=parks.filter(p=>p.games?.[key]).flatMap(p=>[p.name,...String(p.aliases||'').split('·')].filter(x=>x.trim()).map(n=>[p.id,norm(n)]));
  if(!sites.length)return [];
  const main=await page(url), divisions=new Map(), result=new Map();
  for(const [,link] of main.matchAll(/href="(\/baseball\/Events\/Schedule\/[^"]+\?division=[^"]+)"/gi)){
    const a=new URL(link,url);
    if(a.pathname!==url.pathname)continue;
    const div=a.searchParams.get('division'),age=Number(div.match(/^\s*(\d{1,2})\s*U\b/i)?.[1]);
    if(age&&groups[age])divisions.set(div,age);
  }
  for(const [div,age] of divisions){
    const query=new URL(url);query.searchParams.set('division',div);
    const html=await page(query.href.replace(/\+/g,'%20'));
    const body=html.split('id="event-details-schedule-body"')[1]?.split('</table>')[0]||'';
    const candidates=Array.isArray(groups[age])?groups[age]:groups[age].split('|');
    for(const [tr] of body.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)){
      if(/\bcancell?ed\b|postponed|rain(?:ed)? out/i.test(tr))continue;
      const teamLinks=[...tr.matchAll(/href="\/baseball\/Teams\/Details\/\d+\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)];
      const place=tr.match(/href="\/baseball\/Sites\/Details\/\d+\/([^"]+)"[^>]*>\s*<span[^>]*>([^<]+)</i);
      if(teamLinks.length!==2||!place)continue;
      const location=plain(place[2]),slug=norm(place[1]),base=location.split(/\s+/);
      const matches=sites.filter(([,n])=>slug===n&&norm(location).startsWith(n+' '));
      if(matches.length!==1)continue;
      const [park,name]=matches[0],end=base.findIndex((_,i)=>norm(base.slice(0,i+1).join(' '))===name);
      const field=base.slice(end+1).join(' ');
      if(end===-1||!field||field.length>60||/\b(tba|tbd|unknown)\b/i.test(field))continue;
      for(const [,text] of teamLinks){
        const match=candidates.filter(t=>norm(t)===norm(text));
        if(match.length!==1)continue;
        const row=[age,match[0],park,field];
        result.set(JSON.stringify(row),row);
      }
    }
  }
  return [...result.values()];
};


})();

// Run from the root of diamond-armory with Node 22+ and Playwright.
// Import public team lists, divisions, site labels and completed game scores.
// Do not publish registration contacts, individual players or organizer pages.
const fs=require('node:fs');
const folder='public/baseballvision/';
const target=folder+'teams.json';
const Pacific=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Los_Angeles'}).format(new Date());
function dates(e){
  const m=e.date.match(/^([A-Za-z]{3})\s+(\d+)(?:\s*[-–]\s*(?:([A-Za-z]{3})\s+)?(\d+))?$/);
  if(!m)throw Error('Unexpected event date format');
  const y=Number(e.year||2026), start=Date.parse(m[1]+' '+m[2]+', '+y+' UTC');
  let end=Date.parse((m[3]||m[1])+' '+(m[4]||m[2])+', '+y+' UTC');
  if(end<start&&m[3])end=Date.parse(m[3]+' '+m[4]+', '+(y+1)+' UTC');
  if(!Number.isFinite(start+end)||end<start)throw Error('Invalid event dates');
  return {start,end};
}
function readDirectory(html){
  // Read data literals only. Do not execute the site or an organizer response.
  const read=(name)=>JSON.parse(html.split('const '+name+'=')[1].split(';\n')[0]);
  return {events:read('events'),parks:read('parks')};
}
async function refresh({events,parks},old,collect,schedules,day=Pacific()){
  const today=Date.parse(day),data={version:1,checked:day,events:{}};
  const todo=Object.entries(events).filter(([k,e])=>/^(?:\d+|[np]\d+)$/.test(k)&&['USSSA','NCS','Perfect Game'].includes(e.org)&&!e.cancelled&&dates(e).end>=today);
  if(!todo.length)throw Error('No upcoming events found. Review event directory before publishing.');
  const report=[];
  async function check([key,e]){
    const previous=old.events?.[key];
    try{
      const {groups,source,empty,registrations,teamIds,venueClasses,venueReview}=await collect(key,e);
      const count=Object.values(groups).flat().length;
      if(!count&&!empty)throw Error('Unverified empty list');
      for(const [age,list] of Object.entries(groups)){
        if(!/^\d{1,2}$/.test(age)||!Array.isArray(list)||list.some(s=>typeof s!=='string'||!s.trim()||s.length>140||/[<>|\r\n]/.test(s)))throw Error('Invalid age or team name');
      }
      const row={date:day,state:count?'ok':'empty',groups,source};
      if(registrations)row.registrations=registrations;
      if(teamIds&&e.org==='USSSA')row.teamIds=teamIds;
      if(venueClasses)row.venueClasses=venueClasses;
      if(venueReview)row.venueReview=true;
      if(e.org==='NCS'&&count&&dates(e).start<=today+10*86400000){
        try{const matches=await schedules(key,e,groups,parks);if(matches.length)row.assignments=matches}
        catch{row.scheduleUnavailable=true;console.warn('::warning::Schedule unavailable for '+key)}
      }
      data.events[key]=row;
      report.push([key,e.org,count,row.state]);
    }catch(err){
      // Keep only last-known groups with their original date. Never carry over a stale game assignment.
      data.events[key]={date:previous?.date||null,state:'unavailable',groups:previous?.groups||{},source:previous?.source||null,...(previous?.teamIds?{teamIds:previous.teamIds}:{}),...(previous?.registrations?{registrations:previous.registrations,venueReview:true}:{})};
      report.push([key,e.org,0,'unavailable']);
      console.warn('::warning::Team listing unavailable for '+key+' ('+e.org+'). Retained prior data.');
    }
  }
  await Promise.all(['NCS','Perfect Game','USSSA'].map(async org=>{
    for(const pair of todo.filter(([,e])=>e.org===org)){
      await check(pair);
      await new Promise(resolve=>setTimeout(resolve,450));
    }
  }));
  data.events=Object.fromEntries(todo.map(([k])=>[k,data.events[k]]));
  const summary=report.sort().map(row=>'| '+row.join(' | ')+' |').join('\n');
  console.log(summary);
  if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'## BaseballVision · '+day+'\n| Event | Organizer | Listed teams | Status |\n|---|---|---:|---|\n'+summary+'\n');
  if(report.every(t=>t[3]==='unavailable'))throw Error('No organizer data could be verified. Previous database retained.');
  return data;
}
async function main(){
  const input=readDirectory(fs.readFileSync(folder+'index.html','utf8').replace(/\r\n/g,'\n'));
  const previous=JSON.parse(fs.readFileSync(target,'utf8'));
  let browser;
  try{
    const run=async(k,e)=>{
      if(e.org!=='USSSA')return collectOther(k,e);
      browser ||=await require('playwright').chromium.launch({headless:true});
      return collectUSSSA(k,e,browser);
    };
    const {scheduledGames}=require('./baseballvision-history.cjs');
    const next=await refresh(input,previous,run,async()=>[]);
    // Check all upcoming events, including those with no published entry list.
    await Promise.all(['NCS','USSSA','Perfect Game'].map(async org=>{
      for(const [key,row] of Object.entries(next.events)){
        const event=input.events[key];
        if(event.org!==org)continue;
        try{
          const games=await scheduledGames(key,event,input.parks,next.checked,dates);
          row.schedule=games;
          console.log('Posted games',key,games.length);
        }catch{
          row.scheduleUnavailable=true;
          console.warn('::warning::Schedule unavailable for '+key);
        }
      }
    }));
    const {refreshHistory,readers}=require('./baseballvision-history.cjs');
    next.history=await refreshHistory(input,previous.history,next.checked,dates,readers);
    console.log('Published scores',Object.values(next.history).reduce((n,b)=>n+b.rows.length,0));
    fs.writeFileSync(target,JSON.stringify(next)+'\n');
  }finally{if(browser)await browser.close()}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={readDirectory,dates,refresh,collectOther,collectUSSSA,collectSchedules};
