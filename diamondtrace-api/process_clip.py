import json,os,shutil,subprocess,hashlib,math
from pathlib import Path
from functools import lru_cache
import numpy as np,cv2,joblib
from features import extract
from chains import associate
from refine import refine
from rolling import rolling
from events import describe
from overlay import render
cv2.setNumThreads(1)

@lru_cache(1)
def model():
    path=Path('/tmp/ball.joblib') if os.getenv('MODEL_HOST') else Path(__file__).with_name('ball.joblib')
    if hashlib.sha256(path.read_bytes()).hexdigest()!='d35fec2a4a3508814ec257739fe73de1a11ef8477344fe13668a1729751204f8':
        raise RuntimeError('Model checksum mismatch')
    m=joblib.load(path)
    m.n_jobs=1
    return m

def check(field):
    clean={}
    for name,lo,hi in [('bases',40,100),('mound',30,75),('age',5,20)]:
        if field.get(name) not in ('',None):
            val=float(field[name])
            if not lo<=val<=hi:raise ValueError('Check the entered '+name+' value.')
            clean[name]=val
    clean['field']=str(field.get('field',''))[:64]
    age=clean.get('age')
    b,m=clean.get('bases'),clean.get('mound')
    issues=[]
    if b and m and (m>=b or m<.54*b or m>.86*b):issues.append('Check the mound and base distance combination.')
    if age:
        low,high=(50,70) if age<=10 else (60,75) if age<=12 else (70,90) if age<=14 else (80,90)
        if b and not low<=b<=high:issues.append('Base distance is unusual for the age. Confirm your league rules.')
        if m and not low*.58<=m<=high*.81:issues.append('Confirm the pitching distance for this age.')
    clean['warnings']=issues
    return clean

def probe(path):
    return json.loads(subprocess.check_output(['ffprobe','-v','error','-protocol_whitelist','file,pipe','-f','mov','-show_streams','-of','json',str(path)],timeout=20,stderr=subprocess.DEVNULL))['streams']

def process(src,dest,known,update):
    v=next((v for v in probe(src) if v['codec_type']=='video'),None)
    if not v or not (0<float(v.get('duration',0))<=60.15) or v['width']*v['height']>9000000:
        raise ValueError('Choose a readable MP4 or MOV up to 60 seconds and 4K.')
    ff=shutil.which('ffmpeg')
    if not ff:raise RuntimeError('Missing encoder')
    path=src
    if (v['width'],v['height'])!=(1280,720) or v.get('side_data_list') or not 24<=int(v.get('nb_frames',0))/float(v['duration'])<=31 or v['codec_name']!='h264' or any(t['codec_type']=='audio' and t['codec_name']!='aac' for t in probe(src)):
        path=dest.with_suffix('.prepared.mp4')
        subprocess.run([ff,'-v','error','-y','-threads','1','-protocol_whitelist','file,pipe','-f','mov','-i',str(src),'-map','0:v:0','-map','0:a:0?','-t','60','-vf','fps=30,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1','-threads','1','-c:v','libx264','-preset','ultrafast','-crf','15','-pix_fmt','yuv420p','-c:a','aac',str(path)],check=True,timeout=300)
    update(8,'Scanning frames')
    rows=[];slow=[]
    def consume(batch):
        A=batch[:,3:]
        prob=model().predict_proba(A)[:,1]
        scores=np.column_stack([batch[:,:3],prob])
        rows.append(scores[prob>=.008])
        slow.append(batch[(A[:,1]>195)&(A[:,1]-A[:,13]>28)&(A[:,34]>22)&(A[:,47]<16)&(A[:,64]<24)&(A[:,81]<22)])
    fps,n=extract(str(path),consume,update)
    candidates=np.vstack(rows) if rows else np.empty((0,4))
    update(65,'Connecting detections')
    tracks=refine(associate(candidates,fps),candidates,fps)
    if slow:tracks=rolling(np.vstack(slow),tracks,fps)
    ev=describe(tracks,1280,720,fps)
    for e in ev:
        pts=tracks[e['index']]['pts']
        fs=sorted(pts)
        dt=(fs[-1]-fs[0])/fps
        span=sum(math.dist(pts[a],pts[b]) for a,b in zip(fs,fs[1:]))
        e.update(seconds=round(dt,3),positions=len(fs),path_px=round(span),mean_px_s=round(span/dt),start_s=round(fs[0]/fps,3))
    update(76,'Encoding replay')
    result=render(str(path),tracks,ev,str(dest),ff,known,update)
    streams=probe(dest)
    if result['frames']!=n or int(streams[0]['nb_frames'])!=n:raise RuntimeError('Frame verification failed')
    if path!=src:path.unlink(missing_ok=True)
    return dict(events=ev,chains=tracks,fps=fps,frames=n,field=known,review='Tracker only',outcome=None,units='1280 x 720 image pixels, seconds',audio=any(s['codec_type']=='audio' for s in streams))

