"""Overlay automatic estimates on the original video. No calibration or labels."""
from collections import Counter
from functools import lru_cache
from pathlib import Path
import subprocess
import tempfile

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


@lru_cache(maxsize=4)
def _encoder(ffmpeg):
    nv = ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '19', '-b:v', '0']
    probe = [ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', 'color=s=1280x720',
             '-frames:v', '1', *nv, '-f', 'null', '-']
    if subprocess.run(probe, capture_output=True).returncode == 0:
        return nv
    return ['-c:v', 'libx264', '-threads','1', '-preset', 'ultrafast', '-crf', '18']


@lru_cache(maxsize=32)
def _font(size, heavy=False):
    for font in (('C:/Windows/Fonts/segoeuib.ttf', 'DejaVuSans-Bold.ttf') if heavy else
                 ('C:/Windows/Fonts/seguisb.ttf', 'DejaVuSans.ttf')):
        try:
            return ImageFont.truetype(font, size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


@lru_cache(maxsize=128)
def _card(width, title, state, clock):
    s = width / 1280
    def q(x):
        return round(s*x)
    image = Image.new('RGBA', (q(670), q(96)))
    d = ImageDraw.Draw(image)
    teal, gray, white = '#60f8cd', '#c3ccd6', '#ffffff'
    accent = '#ffca48' if state == 'PROJECTED' else teal
    d.rounded_rectangle((0, 0, image.width-1, image.height-1), q(13), fill=(6, 16, 29, 225))
    d.polygon([(q(18),q(21)),(q(25),q(14)),(q(32),q(21)),(q(25),q(28))], fill=teal)
    def write(x,y,text,size,color,heavy=False,anchor='lm'):
        d.text((q(x),q(y)), text, font=_font(max(8,q(size)),heavy), fill=color,anchor=anchor)
    write(41,21,'DIAMONDTRACE',15,white,True)
    write(174,21,'AUTO ESTIMATE',14,teal,True)
    d.line((q(18),q(35),q(515),q(35)),fill='#3b4957',width=max(1,q(1)))
    font_size = 23
    while font_size > 11 and _font(q(font_size),True).getlength(title) > q(492):
        font_size -= 1
    write(18,54,title,font_size,white,True)
    write(18,79,'IMAGE SPEED   /   PIXELS PER SECOND',14,gray)
    d.line((q(530),q(14),q(530),q(82)), fill='#3b4957',width=max(1,q(1)))
    write(600,28,state,15,accent,True,'mm')
    write(600,60,clock,28,white,True,'mm')
    rgba = np.asarray(image)
    alpha = rgba[:,:,3:4].astype(np.float32)/255
    return rgba[:,:,:3][:,:,::-1]*alpha, 1-alpha


class Overlay:
    def __init__(self, chains, events, width, height, fps):
        self.w, self.h, self.fps = width, height, fps
        by_id = {int(e['index']):e for e in events}
        self.paths = []
        for i,chain in enumerate(chains):
            pts = {int(f):xy for f,xy in chain['pts'].items()}
            if len(pts)<2:
                continue
            keys = sorted(pts)
            xy = np.array([pts[k] for k in keys], dtype=float)
            x,y = (np.interp(range(keys[0], keys[-1]+1),keys,axis) for axis in xy.T)
            pixels = np.rint(np.column_stack([x,y])).astype(np.int32)
            e = by_id.get(i,dict(kind='flight',text='Ball flight'))
            self.paths.append((keys[0],keys[-1],pts,pixels,e))
        self.paths.sort(key=lambda p:p[:2])
        self.top = sum(np.mean(p[3][:,1]>height*.8) for p in self.paths) >= sum(
            np.mean(p[3][:,1]<height*.2) for p in self.paths)
        self.counts = Counter(p[4]['kind'] for p in self.paths)

    def draw(self, frame, f):
        done = [p for p in self.paths if p[1]<f]
        active = [p for p in self.paths if p[0]<=f<=p[1]]
        current = active[-1] if active else max(done,key=lambda p:p[1],default=None)
        if current is None:
            title = 'Searching for a ball flight' if self.paths else 'No reliable ball track found'
            state,clock = 'TRACK TIME','—'
        else:
            start,end,points,pixels,event = current
            since_end = (f-end)/self.fps
            title = event['text']
            state = ('DETECTED' if f in points else 'PROJECTED') if f<=end else 'TRACK TIME'
            clock = f'{(min(f,end)-start)/self.fps:.2f} s'
            if len(done)==len(self.paths) and since_end>=1.8:
                labels = {'hit':'Batted ball','pitch':'Pitch','flight':'Flight','throw':'Throw'}
                title = '   /   '.join(f'{labels.get(k,"Flight")} × {n}' for k,n in self.counts.items())
                state,clock = 'SEGMENTS', str(len(done))
            if since_end < 1.2:
                s = self.w/1280
                seen = pixels[:f-start+1]
                x,y = map(int,seen[-1])
                ring = (205,248,96) if f in points else (72,202,255)
                shadow = (26,15,5)
                if f>end:
                    ring = (235,235,235)
                target = frame if since_end<=0.45 else frame.copy()
                if len(seen)>1:
                    for color,th in [(shadow,8),((72,202,255),4)]:
                        cv2.polylines(target,[seen],False,color,max(1,round(s*th)),cv2.LINE_AA)
                for color,th in [(shadow,6),(ring,3)]:
                    cv2.circle(target,(x,y),round(14*s),color,max(1,round(s*th)),cv2.LINE_AA)
                if target is not frame:
                    alpha = (1.2-since_end)/.75
                    cv2.addWeighted(target,alpha,frame,1-alpha,0,dst=frame)
        box,alpha = _card(self.w,title,state,clock)
        h,w = box.shape[:2]
        x = round(self.w*.02)
        y = x if self.top else self.h-h-x
        roi = frame[y:y+h,x:x+w]
        roi[:] = roi*alpha + box
        if current and since_end<1.2:
            frames=sorted(points)
            near=[k for k in frames if min(f,end)-5<=k<=min(f,end)+1]
            if len(near)>1:
                speed=np.linalg.norm(np.subtract(points[near[-1]],points[near[0]]))*self.fps/(near[-1]-near[0])
                text=f"{speed:.0f} px/s"
                xx=max(12,min(self.w-175,x+25))
                yy=max(50,min(self.h-65,y-32))
                cv2.rectangle(frame,(xx-6,yy-24),(xx+132,yy+8),(29,16,6),-1)
                cv2.putText(frame,text,(xx,yy),cv2.FONT_HERSHEY_SIMPLEX,.64,(80,214,255),2,cv2.LINE_AA)
        return frame


def render(path, chains, events, target, ffmpeg, known, update):
    """Write a full-length H.264 replay, preserving source audio when present."""
    if Path(path).resolve()==Path(target).resolve():
        raise ValueError('Choose a separate output path')
    cap = cv2.VideoCapture(str(path))
    try:
        width,height,fps = int(cap.get(3)),int(cap.get(4)),cap.get(5)
        if not width or not height or not fps:
            raise ValueError('Unreadable video')
        overlay = Overlay(chains,events,width,height,fps)
        codec = _encoder(str(ffmpeg))
        cmd = [str(ffmpeg),'-v','error','-y','-f','rawvideo','-pix_fmt','bgr24',
               '-s',f'{width}x{height}','-r',f'{fps:.9f}','-i','-','-i',str(path),
               '-map','0:v:0','-map','1:a:0?',*codec,'-pix_fmt','yuv420p','-c:a','copy',
               '-movflags','+faststart',str(target)]
        n=0
        with tempfile.TemporaryFile() as err, subprocess.Popen(cmd,stdin=subprocess.PIPE,stderr=err) as proc:
            try:
                while True:
                    ok,image = cap.read()
                    if not ok:
                        break
                    proc.stdin.write(memoryview(overlay.draw(image,n)))
                    n+=1
                    if n%45==0:update(min(98,76+int(22*n/max(1,cap.get(7)))),"Encoding replay")
                proc.stdin.close()
            except BrokenPipeError:
                pass
            if proc.wait() or not n:
                err.seek(0)
                raise RuntimeError(err.read().decode('utf8','replace')[-1000:] or 'No video encoded')
        return dict(frames=n,fps=fps,encoder=codec[1],events=len(overlay.paths))
    finally:
        cap.release()

