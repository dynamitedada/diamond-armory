const rules='https://www.usssa.com/sports/baseball/pitching-distance';
const normalize=(s)=>String(s||'').normalize('NFKD').replace(/\p{Mark}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').replace(/\bebbetts\b/g,'ebbets').replace(/\bbld\b/g,'big league dreams').replace(/\s+/g,' ').trim();
const phrase=(s,q)=>!!q&&(' '+s+' ').includes(' '+q+' ');
const core=(s)=>normalize(s).replace(/\b(field|park|stadium|diamond|turf)\b/g,'').replace(/\s+/g,' ').trim();
export function inferContext(filename,index,optionalFieldHint=''){
 const name=normalize(String(filename||'').split(/[\\/]/).at(-1).replace(/\.[a-z0-9]{2,5}$/i,''));
 const hint=normalize(optionalFieldHint);
 const ages=[...new Set([...name.matchAll(/\b(?:u\s?(\d{1,2})|(\d{1,2})\s?u(?:aaa|aa|major|open|a)?)\b/g)].map(m=>Number(m[1]??m[2])).filter(n=>n>=5&&n<=18))];
 const age=ages.length===1?ages[0]:null;
 const setup=age===11||age===12?'USSSA example: 50 ft pitching / 70 ft bases. Actual setup unconfirmed.':age===13?'USSSA 13U examples: 54/80 ft or 60 ft 6 in/90 ft. Actual setup unconfirmed.':null;
 const label=f=>({...f,url:index.atlas+'?field='+encodeURIComponent(f.id),printed:f.printed??null});
 const records=Array.isArray(index?.fields)?index.fields:[];
 const hit=(f,s)=>{const b=core(f.name);return b.length>=3&&phrase(s,b);};
 const byName=records.filter(f=>hit(f,name));
 const byHint=hint?records.filter(f=>hit(f,hint)||phrase(hint,normalize(f.city))||phrase(hint,normalize(f.park))):[];
 const city=(f,s)=>phrase(s,normalize(f.city));
 const precise=(f,s)=>phrase(s,normalize(f.id))||(hit(f,s)&&city(f,s));
 const fromHint=records.filter(f=>precise(f,hint));
 const fromName=records.filter(f=>precise(f,name));
 const hintCities=new Set(records.filter(f=>city(f,hint)).map(f=>normalize(f.city)));
 const nameCities=new Set(records.filter(f=>city(f,name)).map(f=>normalize(f.city)));
 const conflictingCities=hintCities.size===1&&nameCities.size===1&&![...hintCities].some(x=>nameCities.has(x));
 const combined=hintCities.size===1?byName.filter(f=>hintCities.has(normalize(f.city))):[];
 const conflict=conflictingCities||
     (fromHint.length===1&&fromName.length===1&&fromHint[0].id!==fromName[0].id)||
     (fromHint.length===1&&byName.length>0&&!byName.some(f=>f.id===fromHint[0].id))||
     (hintCities.size===1&&byName.length>0&&!combined.length);
 const merged=[...new Map([...fromHint,...fromName,...combined,...byHint,...byName].map(f=>[f.id,f])).values()];
 const selected=conflict?null:fromHint.length===1?fromHint[0]:combined.length===1?combined[0]:fromName.length===1?fromName[0]:null;
 const note=conflict?'Filename and entered location point to different fields.':selected?'Field match is location context, not proof of scale or ball depth.':merged.length?(merged.length===1?'One possible field. Add its city only if known.':'Several fields may match. Add the city only if known.'):'No field guessed from age or filename alone.';
 return {age,setup,setupSource:setup?rules:null,matched:selected?label(selected):null,matches:merged.slice(0,12).map(label),note};
}

