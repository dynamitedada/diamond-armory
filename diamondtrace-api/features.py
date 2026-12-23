"""Pixel-only proposals and local time/appearance features for 720p baseball."""
import cv2 as cv
import numpy as np
from collections import deque

def proposals(frames):
    a,b,c,d,e=frames
    short=cv.min(cv.subtract(c,b),cv.subtract(c,d))
    far=cv.min(cv.subtract(c,a),cv.subtract(c,e))
    diff=cv.max(short,far)
    g=cv.GaussianBlur(diff,(3,3),0)
    peaks=(g==cv.dilate(g,np.ones((5,5),np.uint8)))&(g>=9)&(c>=40)
    y,x=np.nonzero(peaks)
    if len(x)>160:
        strength=g[y,x].astype(float)/(10+cv.blur(g,(19,19))[y,x])
        idx=np.argpartition(strength,-160)[-160:]
        y,x=y[idx],x[idx]
    if not len(x):return None
    ys=(y[:,None,None]+np.arange(-10,11)[None,:,None]).clip(0,c.shape[0]-1)
    xs=(x[:,None,None]+np.arange(-10,11)[None,None,:]).clip(0,c.shape[1]-1)
    X=[]
    for im in (c,short,far,cv.absdiff(a,e),cv.absdiff(b,d)):
        patch=im[ys,xs].astype(np.float32)
        X.append(patch[:,10,10])
        for r in (1,3,6,10):
            p=patch[:,10-r:11+r,10-r:11+r]
            X.extend([p.mean((1,2)),p.std((1,2)),p.max((1,2)),(p>22).mean((1,2))])
    p=diff[ys[:,7:14],xs[:,:,7:14]].astype(np.float32)
    w=np.maximum(0,p-0.32*p.max((1,2),keepdims=True))
    w/=np.maximum(1,w.sum((1,2),keepdims=True))
    yy,xx=np.mgrid[-3:4,-3:4]
    dx,dy=[(w*q).sum((1,2)) for q in (xx,yy)]
    X.extend([abs(dx),abs(dy),(w*xx**2).sum((1,2)),(w*yy**2).sum((1,2)),abs((w*xx*yy).sum((1,2)))])
    return np.column_stack([x+dx,y+dy,*X]).astype(np.float32)

def extract(path,consume,update):
    cap=cv.VideoCapture(str(path))
    fps=cap.get(5)
    count=max(1,int(cap.get(7)))
    buf=deque(maxlen=7)
    out=[]
    n=0
    def push(f):
        v=proposals([buf[j] for j in (0,2,3,4,6)])
        if v is not None:out.append(np.column_stack([np.full(len(v),f,np.float32),v]))
    while True:
        ok,im=cap.read()
        if not ok:break
        gray=cv.cvtColor(im,cv.COLOR_BGR2GRAY)
        if n==0:buf.extend([gray]*3)
        buf.append(gray)
        if n>=3:push(n-3)
        n+=1
        if n>1900:raise ValueError("Too many frames")
        if n%40==0:
            if out:consume(np.vstack(out));out.clear()
            update(min(62,8+int(54*n/count)),"Scanning frames")
    cap.release()
    if n<4:raise ValueError('video unreadable or too short')
    for j in range(3):
        buf.append(gray)
        push(n-3+j)
    if out:consume(np.vstack(out))
    return fps,n



