'use strict'
const express=require('express'),{Pool}=require('pg'),sharp=require('sharp'),{rateLimit}=require('express-rate-limit')
const crypto=require('node:crypto'),scrypt=require('node:util').promisify(crypto.scrypt)
const app=express(),pool=new Pool({connectionString:process.env.DATABASE_URL,max:6})
if(!process.env.DATABASE_URL||!process.env.REVIEW_KEY)throw Error('Missing service configuration')
const query=async(sql,args)=>(await pool.query(sql,args)).rows
const digest=s=>crypto.createHash('sha256').update(s).digest()
const generate=()=>crypto.randomBytes(32).toString('hex')
const rate=limit=>rateLimit({windowMs:15*60000,limit,standardHeaders:true,legacyHeaders:false})
const authLimit=rate(30),writeLimit=rate(18)
app.disable('x-powered-by');app.set('trust proxy',1)
app.use((req,res,next)=>{
res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'})
if(req.headers.origin==='https://dynamitedada.github.io')res.set({'Access-Control-Allow-Origin':req.headers.origin,'Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Methods':'GET, POST, OPTIONS'})
if(req.method==='OPTIONS')return res.sendStatus(204)
next()
})
app.get('/health',async(req,res)=>{await query('select 1');res.json({ok:true})})
app.use(rate(300))
const json=express.json({limit:'4kb'})
const token=req=>(req.get('authorization')||'').replace(/^Bearer /,'')
async function member(req,res,next){
let [u]=await query('select uid from sessions where key=$1 and expires>now()',[digest(token(req))])
if(!u)return res.sendStatus(401)
req.uid=u.uid;next()
}
function admin(req,res,next){
if(!crypto.timingSafeEqual(digest(token(req)),digest(process.env.REVIEW_KEY)))return res.sendStatus(403)
next()
}
let busy=0
app.post(['/login','/register'],authLimit,json,async(req,res)=>{
let {username,password}=req.body||{}
if(typeof username!=='string'||!/^[A-Za-z0-9_-]{3,28}$/.test(username)||typeof password!=='string'||password.length<12||password.length>128)return res.sendStatus(400)
if(busy>=3)return res.sendStatus(503)
busy++
try{
username=username.toLowerCase()
let [u]=await query('select * from members where username=$1',[username])
const salt=u?.salt||generate(),hash=await scrypt(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024})
if(req.path==='/register'){
if(u)return res.sendStatus(409)
;[u]=await query('insert into members(username,salt,hash) values($1,$2,$3) returning id',[username,salt,hash])
}else if(!u||!crypto.timingSafeEqual(hash,u.hash))return res.sendStatus(401)
const value=generate()
await query('delete from sessions where expires<now()')
await query('insert into sessions(key,uid) values($1,$2)',[digest(value),u.id])
res.json({token:value})
}finally{busy--}
})
app.post('/logout',member,async(req,res)=>{await query('delete from sessions where key=$1',[digest(token(req))]);res.json({ok:true})})
app.post('/delete',member,json,async(req,res)=>{if(req.body?.confirm!==true)return res.sendStatus(400);await query('delete from members where id=$1',[req.uid]);res.json({ok:true})})
app.post('/preferences',writeLimit,member,json,async(req,res)=>{
const {nickname,team,age,radius}=req.body||{}
if(typeof nickname!=='string'||nickname.length>40||typeof team!=='string'||team.length>90||!Number.isInteger(age)||age!==0&&(age<5||age>19)||![5,10,25,50,100,250].includes(radius))return res.sendStatus(400)
await query("update members set prefs=$1 where id=$2",[JSON.stringify({nickname:nickname.trim(),team:team.trim(),age,radius}),req.uid])
res.json({ok:true})
})
app.get('/myphoto/:id',member,async(req,res)=>{
if(!/^\d{1,9}$/.test(req.params.id))return res.sendStatus(400)
let [p]=await query('select photo from evidence where uid=$1 and id=$2',[req.uid,+req.params.id])
if(!p?.photo)return res.sendStatus(404)
res.type('jpeg').send(p.photo)
})
app.get('/me',member,async(req,res)=>{
let [user]=await query('select r.*,m.prefs from ratings r join members m on m.id=r.uid where r.uid=$1',[req.uid])
let items=await query('select id,field,spot,feet,status,method,observed,note,config,photo is not null as attached from evidence where uid=$1 order by id desc',[req.uid])
res.json({user,items})
})
app.get('/profiles',async(req,res)=>{
res.json(await query("select e.id,e.uid,field,spot,feet,weight from evidence e join ratings r using(uid) where status='approved' and config='Permanent' and method in (1,2,3,6) and feet>0 order by e.id"))
})
const fields=new Set(require('./fields.json'))
app.post('/submit',writeLimit,member,express.json({limit:'1250kb'}),async(req,res)=>{
let {field,spot,feet,method,config,observed,note,image}=req.body||{}
let [min,max]=spot==='pitch'?[30,65]:spot==='base'?[40,95]:[60,600]
if(!fields.has(field)||!['-45','-22.5','0','22.5','45','pitch','base'].includes(spot)||!['Unknown','Temporary','Permanent'].includes(config)||![0,1,2,3,4,5,6].includes(method)||typeof feet!=='number'||!Number.isInteger(feet*2)||(feet===0?![0,5,6].includes(method):feet<min||feet>max)||typeof note!=='string'||note.length>1000||(!image&&note.trim().length<10)||typeof observed!=='string'||!/^\d{4}-\d\d-\d\d$/.test(observed)||!Number.isFinite(Date.parse(observed))||Date.parse(observed)>Date.now()+86400000||new Date(observed).toISOString().slice(0,10)!==observed)return res.sendStatus(400)
let photo=null
if(image){
if(typeof image!=='string'||!image.startsWith('data:image/jpeg;base64,')||image.length>1200000)return res.sendStatus(400)
try{
let src=Buffer.from(image.slice(23),'base64')
if(src[0]!==255||src[1]!==216)return res.sendStatus(400)
photo=await sharp(src,{limitInputPixels:4000000}).rotate().resize(1440,1440,{fit:'inside',withoutEnlargement:true}).jpeg({quality:82}).toBuffer()
}catch{return res.sendStatus(400)}
}
let db=await pool.connect()
try{
await db.query('BEGIN')
await db.query('select pg_advisory_xact_lock(771)')
let [x]=(await db.query("select count(*) filter(where uid=$1 and status='pending') as pending,pg_database_size(current_database()) as size from evidence",[req.uid])).rows
if(+x.pending>=12||+x.size>750000000){await db.query('ROLLBACK');return res.sendStatus(429)}
let [item]=(await db.query('insert into evidence(uid,field,spot,feet,method,config,observed,note,photo) values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id',[req.uid,field,spot,feet,method,config,observed,note,photo])).rows
await db.query('COMMIT');res.json(item)
}catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
})
app.get('/review',(_,res)=>res.sendFile(__dirname+'/review.html'))
app.get('/queue',admin,async(req,res)=>res.json(await query('select e.id,e.uid,username,field,spot,feet,method,config,observed,note,status,photo is not null as attached from evidence e join members m on e.uid=m.id where e.id<$1 order by id desc limit 100',[Number(req.query.before)||2147483647])))
app.get('/photo/:id',admin,async(req,res)=>{let [x]=await query('select photo from evidence where id=$1',[req.params.id]);if(!x?.photo)return res.sendStatus(404);res.type('jpeg').send(x.photo)})
app.post('/review',admin,json,async(req,res)=>{
let {id,status}=req.body||{}
if(!Number.isInteger(id)||!['pending','approved','rejected'].includes(status))return res.sendStatus(400)
await query("update evidence set status=$1, photo=case when $1='rejected' then null else photo end where id=$2",[status,id]);res.json({ok:true})
})
app.use((err,req,res,next)=>{res.sendStatus(err.status===413?413:err.status===400?400:500)})
pool.on('error',()=>console.warn('Database connection interrupted'))
query("CREATE TABLE IF NOT EXISTS members(id serial primary key, username text unique not null,salt text not null,hash bytea not null); ALTER TABLE members ADD COLUMN IF NOT EXISTS prefs jsonb NOT NULL DEFAULT '{}'::jsonb; CREATE TABLE IF NOT EXISTS sessions(key bytea primary key, uid int references members on delete cascade,expires timestamptz default now()+interval '7 days'); CREATE TABLE IF NOT EXISTS evidence(id serial primary key,uid int references members on delete cascade,field text,spot text,feet real,method int,config text,observed date,note text,photo bytea,status text default 'pending'); CREATE OR REPLACE VIEW ratings AS WITH t AS (select m.id uid,username,count(e.id) filter(where status='approved')::int accepted,count(e.id) filter(where status<>'pending')::int reviewed,count(distinct field) filter(where status='approved' and field not like '%-other') diamonds from members m left join evidence e on m.id=e.uid group by m.id) select *,case when diamonds>=3 and accepted>=.8*reviewed then 2 else 1 end weight from t").then(()=>app.listen(process.env.PORT||3000,'0.0.0.0')).catch(e=>{console.error('Database initialization failed',e.code);process.exit(1)})
