"""Reconnect physically consistent fragments. Only insert real local peaks."""
import numpy as np

def refine(chains,rows,fps):
    merged=[]
    for ch in chains:
        p=ch['pts']
        a,b=min(p),max(p)
        if merged:
            prev=merged[-1]
            q=prev['pts']
            gap=a-max(q)
            if 0<gap<=.32*fps:
                def velocity(t,tail):
                    ks=sorted(t)[-6:] if tail else sorted(t)[:6]
                    return (np.array(t[ks[-1]])-t[ks[0]])/(ks[-1]-ks[0])
                u,v=velocity(q,True),velocity(p,False)
                w=(np.array(p[a])-q[max(q)])/gap
                if abs(w[0])>5 and max(abs(u[0]-w[0]),abs(v[0]-w[0]))<.38*abs(w[0])+1 and abs(w[1]-(u[1]+v[1])/2)<5 and abs(u[1]-v[1])<12:
                    q.update(p)
                    prev['score']=min(ch['score'],prev['score'])
                    continue
        merged.append(ch)
    out=[]
    for ch in merged:
        p=ch['pts']
        fs=sorted(p)
        xy=np.array([p[k] for k in fs])
        speed=np.linalg.norm(xy[-1]-xy[0])/(fs[-1]-fs[0])
        if len(fs)>fps and speed<10 and ch['score']<.76 and abs(xy[-1,0]-xy[0,0])>250:continue
        if ch['score']<.71 and speed<8:continue
        if speed<5 and abs(xy[0,0]-xy[-1,0])>3*abs(xy[0,1]-xy[-1,1]) and np.ptp(xy[:,1])<20:continue
        for a,b in zip(fs,fs[1:]):
            if not 2<=b-a<=6:continue
            for f in range(a+1,b):
                lo,hi=np.searchsorted(rows[:,0],[f,f+1])
                cand=rows[lo:hi]
                if not len(cand):continue
                expected=np.array(p[a])+(np.array(p[b])-p[a])*(f-a)/(b-a)
                d=np.linalg.norm(cand[:,1:3]-expected,axis=1)
                j=np.argmin(d)
                if d[j]<4 and (cand[j,3]>.008 or d[j]<1.6) and (d<5).sum()==1:
                    p[f]=list(cand[j,1:3])
        ch['pts']=dict(sorted(p.items()))
        out.append(ch)
    return out
