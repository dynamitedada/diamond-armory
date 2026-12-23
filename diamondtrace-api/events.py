"""Infer tentative events from ball motion in a mostly fixed backstop view.

Input coordinates are image pixels. No footage identities, field marks, scorer
labels, player detections or reviewed locations are used. Direction means screen
direction. A ball track alone cannot prove a catch, tag or safe/out decision.
"""
from math import hypot, isfinite
from types import SimpleNamespace


def _motion(index, chain, width, height, fps):
    points = sorted((int(t), float(x) / width, float(y) / height)
                    for t, (x, y) in chain["pts"].items()
                    if isfinite(x) and isfinite(y))
    if len(points) < 2:
        return None
    start, x, y = points[0]
    end, u, v = points[-1]
    if end <= start:
        return None
    dx, dy = u - x, v - y
    duration = (end - start) / fps
    apex = min(p[2] for p in points)
    rise, fall = y - apex, v - apex
    # Compare to the chord so a nearly straight descending pitch is not
    # mistaken for the parabolic arc of a cross-diamond throw.
    arc = max(y + dy * (t-start)/(end-start) - py for t, _, py in points)
    side = "right" if dx > 0 else "left"
    central = abs(x - .5) < .16
    horizontal = abs(dx) >= .065 and abs(dy) <= abs(dx) * 1.15
    inbound = (central and .10 <= duration <= 1.4 and dy >= .035
               and dy > abs(dx) * .48 and rise < .055 and abs(dx) < .28)
    return SimpleNamespace(index=index, start=start, end=end, x=x, y=y, u=u, v=v,
                           dx=dx, dy=dy, duration=duration, rise=rise, fall=fall,
                           arc=arc, side=side, central=central, horizontal=horizontal,
                           inbound=inbound)


def _contact(a, b, fps):
    # A rapid reversal close to the preceding track endpoint supports a
    # contact inference even from an oblique camera. Allow a short blind zone.
    gap = (b.start - a.end) / fps
    if not (-.04 <= gap <= .38 and a.central and a.duration <= 1.4):
        return False
    side_view = abs(a.dx)>.2 and a.dx*b.dx<0 and abs(b.dx)>.35
    if hypot(b.x-a.u, b.y-a.v) > (.27 if side_view else .10) + max(gap, 0) * .48:
        return False
    ax, ay = a.dx, a.dy
    bx, by = b.dx, b.dy
    reversed_course = ax * bx + ay * by < -.10 * hypot(ax, ay) * hypot(bx, by)
    return (reversed_course and (a.inbound or abs(ax) > .13 or ay > .02)
            and (b.rise > .025 or abs(bx) > .05))


def _transfer(a, b, fps):
    gap = (b.start - a.end) / fps
    near = abs(a.u-b.x) <= .14 and abs(a.v-b.y) <= .23
    return (.40 <= gap <= 2.65 and near and b.rise > .036
            and (b.fall > .02 or b.dy < -.075))


def _continuation(a, b, fps):
    gap = (b.start - a.end) / fps
    if not (0 < gap <= .34):
        return False
    speed = a.dx / a.duration
    return (a.dx * b.dx > 0 and abs(b.x-a.u-speed*gap) < .05
            and abs(b.y-a.v) < .08 and abs(a.dx) > .025)


def describe(chains, width, height, fps):
    """Return chronological events retaining each chain's original index."""
    if width <= 0 or height <= 0 or fps <= 0:
        raise ValueError("Positive dimensions and fps required")
    motions = [_motion(i, c, width, height, fps) for i,c in enumerate(chains)]
    ordered = sorted((m for m in motions if m), key=lambda m: m.start)
    events = []
    for i, m in enumerate(ordered):
        prev = ordered[i-1] if i else None
        nxt = ordered[i+1] if i+1 < len(ordered) else None
        side = m.side
        if chains[m.index].get("rolling"):
            kind, text = "hit", "Possible ground ball toward " + side
        elif prev and events[-1]["kind"] == "pitch" and _contact(prev, m, fps):
            kind = "hit"
            text = "Contact toward " + (side + " side" if abs(m.dx) > .05 else "the middle")
        elif prev and events[-1]["kind"] == "pitch" and _transfer(prev, m, fps):
            kind = "throw"
            text = "Likely catcher throw " + ("up the middle" if abs(m.u-.5) < .065 else "toward " + side)
        elif prev and events[-1]["kind"]!="flight" and _continuation(prev, m, fps):
            kind, text = events[-1]["kind"], events[-1]["text"]
        elif nxt and _contact(m, nxt, fps):
            kind, text = "pitch", "Pitch toward the plate"
        elif nxt and m.central and m.dy>.035 and m.rise<.035 and _transfer(m,nxt,fps):
            kind, text = "pitch", "Likely pitch toward the plate"
        elif m.inbound:
            kind, text = "pitch", "Likely pitch toward the plate"
        elif (nxt and m.central and abs(m.dx)>.065 and m.dx*nxt.dx<0
              and .4<(nxt.start-m.end)/fps<3.2 and abs(m.u-nxt.x)<.15
              and abs(nxt.dx)>.21 and abs(m.dx)<abs(nxt.dx)*.72):
            kind, text = "hit", "Likely ball in play toward " + side
        elif (m.horizontal and abs(m.dx)/m.duration>.30 and
              ((nxt and abs(nxt.x-m.u)<.2 and m.dx*nxt.dx>0
                and 0<(nxt.start-m.end)/fps<.55 and abs(nxt.y-m.v)<.07)
               or (prev and abs(prev.u-m.x)<.2 and prev.dx*m.dx>0
                   and 0<(m.start-prev.end)/fps<.55 and abs(prev.v-m.y)<.07))):
            kind, text = "throw", "Possible throw toward " + side
        elif (m.horizontal and abs(m.dx)>.25 and m.duration<1.9
              and abs(m.dy)<.22 and abs(m.dx)/m.duration>.23):
            kind, text = "throw", "Likely throw toward " + side
        elif (m.horizontal and abs(m.dx) > .13 and m.arc >= .012
              and m.duration < 2.4 and m.rise < .30):
            kind, text = "throw", "Infield throw toward " + side
        elif (m.rise >= .07 and m.fall >= .04 and m.duration <= 1.9
              and (m.horizontal or (m.central and abs(m.u-.5) < .1))):
            kind = "throw"
            text = "Likely throw " + ("up the middle" if abs(m.u-.5) < .08 else "toward " + side)
        elif (prev and events[-1]["kind"] in ("hit", "throw")
              and .23 <= (m.start-prev.end)/fps < 2.8 and m.horizontal
              and abs(m.x-prev.u) < .20):
            kind, text = "throw", "Likely throw toward " + side
        else:
            kind = "flight"
            text = ("Ball moving " + side if abs(m.dx) > .025 else "Ball in motion")
        events.append(dict(start=m.start, end=m.end, kind=kind, text=text, index=m.index))
    return events
