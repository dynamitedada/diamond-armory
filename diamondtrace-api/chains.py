"""Automatic ball paths from per-frame point candidates.

Inputs use 1280x720 reference pixels, any fps. The score ranks paths and
is not calibrated as a probability. Returned points are observations only.
"""
import math
import numpy as np


def _nodes(rows, threshold=.05):
    # Near-identical proposals from different filter scales need only one state.
    by_frame = {}
    for f, x, y, p in rows:
        if p >= threshold and 0 <= x < 1280 and 0 <= y < 720 and math.isfinite(x + y + p + f):
            by_frame.setdefault(int(f), []).append((float(p),float(x),float(y)))
    out = {}
    for f, candidates in by_frame.items():
        group = []
        for p,x,y in sorted(candidates,reverse=True):
            if all((x-u)**2+(y-v)**2>6 for _,u,v,_ in group):
                group.append((f,x,y,min(p,1.0)))
                if len(group)==22:
                    break
        out[f] = group
    return out


def _trace(nodes, step, fast=False):
    # State is the final pair of observations. Multiple velocity hypotheses
    # can arrive at one point, so a crossing does not force an identity switch.
    states = {}
    ends = []
    maxgap = max(2,round(4/step))
    for f in sorted(nodes):
        for cur in nodes[f]:
            _,x,y,p = cur
            best = []
            for gap in range(1,maxgap+1):
                dt = gap*step
                for prev in nodes.get(f-gap,()):
                    _,u,v,q = prev
                    vx,vy = (x-u)/dt,(y-v)/dt
                    speed = math.hypot(vx,vy)
                    if not (7 if fast else 1.1) < speed < (52 if fast else 80):
                        continue
                    gain = -.42+2.35*p**.77 - .16*(gap-1)*step
                    if fast:
                        gain = .49+.50*p-.12*(gap-1)*step
                    val = -.42+2.35*q**.77 + gain
                    parent = None
                    for old in states[prev]:
                        if old[0]+gain<=val:
                            break
                        dv = math.hypot(vx-old[1],vy-old[2])
                        # Temporal quantisation and perspective both affect
                        # apparent acceleration. Allow repeats across short gaps.
                        limit = 1.25/step+.26*speed+.33*(dt+old[3])
                        if fast:
                            limit = 1.6/step+.16*speed+.28*(dt+old[3])
                        if dv>limit and gap>1:
                            dv = min(dv,math.hypot(vx*gap/(gap-1)-old[1],vy*gap/(gap-1)-old[2])+.12*speed)
                        if dv>limit and old[3]>step:
                            r = old[3]/(old[3]-step)
                            dv = min(dv,math.hypot(vx-r*old[1],vy-r*old[2])+.12*speed)
                        if dv > limit:
                            continue
                        candidate = old[0]+gain-1.1*(dv/limit)**2
                        if candidate>val:
                            val,parent = candidate,old
                    length = 2 if parent is None else parent[4]+1
                    best.append((val,vx,vy,dt,length,prev,cur,parent))
            best.sort(key=lambda e:e[0],reverse=True)
            states[cur]=best[:8]
            if best and best[0][4]>=5:
                ends.append(best[0])
    return sorted(ends,key=lambda e:e[0],reverse=True)


def _grade(path,step):
    a=np.asarray(path)
    time=a[:,0]*step
    delta=np.diff(a[:,1:3],axis=0)
    dt=np.diff(time)
    distances=np.linalg.norm(delta,axis=1)
    length=distances.sum()
    speed=length/(time[-1]-time[0])
    density=len(path)/(a[-1,0]-a[0,0]+1)
    confidence=a[:,3].mean()
    if length<43 or speed<2.45 or density<.35 or np.median(distances/dt)<2.25:
        return 0.
    if np.linalg.norm(a[-1,1:3]-a[0,1:3]) < .5*length:
        return 0.
    if speed>35 and density<.68:
        return 0.
    # Linear interpolation residual at interior samples, robust to occasional
    # bounces, frame repeats, and missing observations.
    vel=delta/dt[:,None]
    residual=np.linalg.norm(np.diff(vel,axis=0),axis=1)/(1/dt[1:]+1/dt[:-1])
    smooth=float(np.median(residual))
    if smooth>1.2+.08*speed or confidence<.25:
        return 0.
    if speed<4.3 and (confidence<.32 or smooth>1.3 or len(path)<8):
        return 0.
    if len(path)<7 and (speed<6 or confidence<.65 or density<.55):
        return 0.
    # Light spots on clothing often move in a smooth but oscillating path.
    # Enforce locally quadratic flight (including the deceleration caused by
    # perspective). A robust percentile tolerates bounce and skipped frames.
    if len(path)>=9:
        windows=np.lib.stride_tricks.sliding_window_view(a[:,:3],9,axis=0)
        t=windows[:,0]-windows[:,0,4:5]
        design=np.stack([t**2,t,np.ones_like(t)],axis=-1)
        fit=np.linalg.pinv(design)@windows[:,1:].transpose(0,2,1)
        error=np.linalg.norm(fit[:,2]-windows[:,1:,4],axis=1)
        if np.quantile(error,.75)>1.4+.11*speed:
            return 0.
    return float(.39*confidence+.17*min(1,speed/10)+.15*min(1,len(path)/16)
                 +.14*density+.15/(1+smooth/(1+.08*speed)))


def _arc(path,step):
    """Fast dim balls can be supported by gravity and smooth traversal."""
    a=np.asarray(path)
    x,y=a[:,1:3].T
    t=(a[:,0]-a[0,0])*step
    if abs(x[-1]-x[0])<115 or len(a)<.4*(a[-1,0]-a[0,0]):
        return False
    if np.any(np.diff(x)*(x[-1]-x[0])<=0):
        return False
    # A projected parabola is smooth despite occasional repeated video frames.
    u=(x-x.mean())/(x[-1]-x[0])
    fit=np.polyfit(u,y,2)
    errors=np.abs(np.polyval(fit,u)-y)
    if fit[0]<7 or np.quantile(errors,.85)>1.75:
        return False
    velocity=abs(x[-1]-x[0])/t[-1]
    travel=np.abs(np.polyval(np.polyfit(t,x,2),t)-x)/velocity
    return np.quantile(travel,.85)<.51 and a[:,3].mean()>.055


def associate(rows,fps):
    """Return time-ordered {pts: {frame: [x,y]}, score: float} segments."""
    if not math.isfinite(fps) or fps<=0:
        raise ValueError("fps must be positive")
    step=30./fps
    nodes=_nodes(rows)
    occupied=set()
    accepted=[]
    for end in _trace(nodes,step):
        if end[6][0] in occupied:
            continue
        path=[end[6]]
        while end is not None and end[5][0] not in occupied:
            path.append(end[5])
            end=end[-1]
        if len(path)<5:
            continue
        path.reverse()
        score=_grade(path,step)
        if score<.68:
            continue
        occupied.update(range(path[0][0],path[-1][0]+1))
        accepted.append(dict(pts={f:[x,y] for f,x,y,p in path},score=score))
    def open_rows():
        for row in rows:
            if row[0] not in occupied:
                yield row
    dim=_nodes(open_rows(),.016)
    for end in _trace(dim,step,fast=True):
        if end[4]<9 or end[6][0] in occupied:
            continue
        path=[end[6]]
        while end is not None and end[5][0] not in occupied:
            path.append(end[5])
            end=end[-1]
        path.reverse()
        if len(path)<9 or not _arc(path,step):
            continue
        occupied.update(range(path[0][0],path[-1][0]+1))
        accepted.append(dict(pts={f:[x,y] for f,x,y,p in path},score=.68))
    return sorted(accepted,key=lambda item:min(item["pts"]))
