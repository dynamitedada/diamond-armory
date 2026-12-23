import os,threading,time,secrets,tempfile,shutil,hashlib,json,logging
from pathlib import Path
from flask import Flask,request,abort,jsonify,send_file
from concurrent.futures import ThreadPoolExecutor
import redis
from process_clip import process,check
app=Flask(__name__)
app.config['MAX_CONTENT_LENGTH']=100*1024**2
db=redis.Redis(host=os.environ['MODEL_HOST'],port=6379,socket_connect_timeout=4,socket_timeout=10)
digest='d35fec2a4a3508814ec257739fe73de1a11ef8477344fe13668a1729751204f8'
weights=Path('/tmp/ball.joblib')
jobs={}
gate=threading.BoundedSemaphore(3)
pool=ThreadPoolExecutor(1)
origin='https://dynamitedada.github.io'
def restore():
    if weights.exists():return True
    data=db.get(digest)
    if not data or hashlib.sha256(data).hexdigest()!=digest:return False
    with tempfile.NamedTemporaryFile(dir='/tmp',delete=False) as f:
        f.write(data)
    os.replace(f.name,weights)
    return True

@app.after_request
def cors(resp):
    resp.headers.update({'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, DELETE, OPTIONS','Access-Control-Allow-Headers':'Content-Type, X-Job','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'})
    return resp

@app.get('/health')
def health():return jsonify(ok=True)

@app.get('/ready')
def ready():
    try:return jsonify(tracker=restore(),astra=False)
    except redis.RedisError:return jsonify(tracker=False,astra=False),503

@app.post('/install')
def install():
    if request.content_length!=1602822:abort(400)
    data=request.get_data()
    if hashlib.sha256(data).hexdigest()!=digest:abort(400)
    db.set(digest,data)
    return jsonify(tracker=restore())

def purge():
    for key,j in list(jobs.items()):
        if j.get('expires',float('inf'))<=time.time():
            jobs.pop(key,None)
            shutil.rmtree(j['path'],ignore_errors=True)

def cleanup():
    while True:
        time.sleep(30)
        purge()
threading.Thread(target=cleanup,daemon=True).start()

def run(j,known):
    def update(p,msg):j.update(progress=p,message=msg)
    folder=j['path']
    try:
        result=process(folder/'raw.mp4',folder/'replay.mp4',known,update)
        (folder/'data.json').write_text(json.dumps(result))
        result.pop('chains')
        j.update(status='ready',progress=100,summary=result,message='Replay ready')
    except Exception as e:
        logging.exception('Failed to process clip')
        j.update(status='error',message='Could not process this clip. Use a 60-second or shorter MP4 or MOV.')
    finally:
        for f in folder.glob('*'):
            if f.name not in ('data.json','replay.mp4') or j['status']=='error':f.unlink(missing_ok=True)
        j['expires']=time.time()+1800
        gate.release()

@app.post('/upload')
def upload():
    if request.headers.get('Origin') not in (None,origin):abort(403)
    purge()
    if not gate.acquire(False):return jsonify(error='The processor is busy. Try again in a minute.'),429
    folder=None
    try:
        if not restore():return jsonify(error='The tracker is offline.'),503
        if len(jobs)>=16 or shutil.disk_usage('/tmp').free<550000000:return jsonify(error='Temporary storage is full. Try later.'),503
        video=request.files.get('video')
        if not video or Path(video.filename).suffix.lower() not in ('.mp4','.mov','.m4v'):abort(400)
        try:known=check(request.form)
        except ValueError:return jsonify(error='Check the field distances and age.'),400
        folder=Path(tempfile.mkdtemp(prefix='play-'))
        video.save(folder/'raw.mp4')
        key=secrets.token_urlsafe(32)
        jobs[key]=dict(path=folder,status='working',progress=1,message='Queued')
        pool.submit(run,jobs[key],known)
        return jsonify(token=key),202
    finally:
        if 'key' not in locals():
            if folder:shutil.rmtree(folder,ignore_errors=True)
            gate.release()

@app.route('/job',methods=['GET','DELETE'])
@app.get('/replay')
@app.get('/data')
def job():
    purge()
    key=request.headers.get('X-Job','')
    j=jobs.get(key)
    if not j:abort(404)
    if request.method=='DELETE':
        if j['status']=='working':abort(409)
        j['expires']=0;purge()
        return '',204
    if request.path=='/job':return jsonify({k:v for k,v in j.items() if k!='path'})
    if j['status']!='ready':abort(409)
    return send_file(j['path']/('replay.mp4' if request.path=='/replay' else 'data.json'))
