const rules='https://www.usssa.com/sports/baseball/pitching-distance';
const normalize=(s)=>String(s||'').normalize('NFKD').replace(/\p{Mark}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').replace(/\bebbetts\b/g,'ebbets').replace(/\bbld\b/g,'big league dreams').replace(/\s+/g,' ').trim();
const phrase=(s,q)=>!!q&&(' '+s+' ').includes(' '+q+' ');
const core=(s)=>normalize(s).replace(/\b(field|park|stadium|diamond|turf)\b/g,'').replace(/\s+/g,' ').trim();
export function inferContext(filename,index,optionalFieldHint=''){
 const name=normalize(String(filename||'').split(/[\\/]/).at(-1).replace(/\.[a-z0-9]{2,5}$/i,''));
 const hint=normalize(optionalFieldHint);
 const ages=[...new Set([...name.matchAll(/\b(?:u\s?(\d{1,2})|(\d{1,2})\s?u(?:aaa|aa|major|open|a)?)\b/g)].map(m=>Number(m[1]??m[2])).filter(n=>n>=5&&n<=18))];
 const age=ages.length===1?ages[0]:null;
 const setup=age===11||age===12?'50 ft pitching / 70 ft bases (division hint only)':age===13?'13U can use different layouts; verify the event setup.':null;
 const label=f=>({...f,url:index.atlas+'?field='+encodeURIComponent(f.id),printed:f.printed??null});
 const records=Array.isArray(index?.fields)?index.fields:[];
 const hit=(f,s)=>{const b=core(f.name);return b.length>=3&&phrase(s,b);};
 const byName=records.filter(f=>hit(f,name));
 const byHint=hint?records.filter(f=>hit(f,hint)||phrase(hint,normalize(f.city))||phrase(hint,normalize(f.park))):[];
 const precise=(f,s)=>hit(f,s)&&(phrase(s,normalize(f.city))||phrase(s,normalize(f.id)));
 const fromHint=records.filter(f=>precise(f,hint));
 const fromName=records.filter(f=>precise(f,name));
 const conflict=fromHint.length===1&&fromName.length===1&&fromHint[0].id!==fromName[0].id;
 const merged=[...new Map([...fromHint,...fromName,...byHint,...byName].map(f=>[f.id,f])).values()];
 const selected=conflict?null:fromHint.length===1?fromHint[0]:fromName.length===1?fromName[0]:null;
 const note=conflict?'Filename and entered location point to different fields.':selected?'Field match is location context, not proof of scale or ball depth.':merged.length?'Several fields may match. Add the city or park only if known.':'No field guessed from age or filename alone.';
 return {age,setup,setupSource:setup?rules:null,matched:selected?label(selected):null,matches:merged.slice(0,12).map(label),note};
}
