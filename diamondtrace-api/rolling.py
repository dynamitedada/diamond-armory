"""Detect isolated bright rolling or bouncing objects against a quiet background."""
import numpy as np
def rolling(D,chains,fps):
    A=D[:,3:]
    mask=(A[:,1]>195)&(A[:,1]-A[:,13]>28)&(A[:,34]>22)&(A[:,47]<16)&(A[:,64]<24)&(A[:,81]<22)
    occupied={f for ch in chains for f in range(min(ch['pts']),max(ch['pts'])+1)}
    active=[]
    completed=[]
    for f,x,y in D[mask,:3]:
        f=int(f)
        if f in occupied:continue
        candidates=[]
        if len(active)>100:
            completed.extend(c for c in active if f-c[-1][0]>4)
            active=[c for c in active if f-c[-1][0]<=4]
        for c in active:
            t,u,v=c[-1]
            gap=f-t
            if not 0<gap<=4 or np.hypot(x-u,y-v)>12*gap:continue
            if len(c)>1:
                r,a,b=c[-2]
                err=np.hypot((x-u)/gap-(u-a)/(t-r),(y-v)/gap-(v-b)/(t-r))
                if err>3.6:continue
            else:err=np.hypot(x-u,y-v)/gap
            candidates.append((err+gap,c))
        if candidates:
            min(candidates,key=lambda e:e[0])[1].append((f,x,y))
        else:active.append([(f,x,y)])
    for c in sorted(completed+active,key=len,reverse=True):
        if len(c)<.85*fps:break
        t,x,y=np.array(c).T
        if np.ptp(y)<15:continue
        speed=np.hypot(np.diff(x),np.diff(y))/np.diff(t)
        if np.median(speed[-8:])>.85*np.median(speed[:8]):continue
        if any(f in occupied for f in range(int(t[0]),int(t[-1])+1)):continue
        d=np.hypot(x[-1]-x[0],y[-1]-y[0])
        path=np.hypot(np.diff(x),np.diff(y)).sum()
        if d<34 or d<.60*path or len(c)<.64*(t[-1]-t[0]):continue
        chains.append(dict(pts={f:[float(x),float(y)] for f,x,y in c},score=.60,rolling=True))
        occupied.update(range(int(t[0]),int(t[-1])+1))
    return sorted(chains,key=lambda c:min(c['pts']))
