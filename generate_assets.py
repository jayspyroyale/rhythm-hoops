#!/usr/bin/env python3
"""
generate_assets.py - procedural cel-shaded pixel-art asset pipeline (Pillow only).

Outputs (into public/assets/):
  players_{home,away}_{0,1}.png   player sprite sheets (player + defenders x 2 skin tones)
  ball.png                        equirectangular basketball texture
  shadow.png                      blob shadow
  fx.png                          fire / shockwave / spark / glow sheet (8 x 4 cells of 128px)
  atlas.json                      frame atlas for everything above

Characters are built from a tiny 3D skeleton (2-bone IK limbs) that is rotated to 5 camera
yaws (0/45/90/135/180 deg; the other side is mirrored in-engine), flattened to 2D, then
cel-shaded with a 3-tone ramp, a 1px outline and a right-hand rim light.

Run:  python generate_assets.py
"""
import json
import math
import os
import random

from PIL import Image, ImageChops, ImageDraw, ImageFilter

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public", "assets")

# ----------------------------------------------------------------------------- constants
FW, FH = 96, 128            # sprite frame size (px)
FEET_Y = 112                # y of the floor line inside a frame
FRAMES = 6                  # frames per animation per direction
DIRS = [0, 45, 90, 135, 180]
PX_PER_M = 42.0             # a 84px tall player == 2.0m

# name: (fps, loop)
ANIMS = {
    "idle": (6, True),
    "dribble": (12, True),
    "sprint": (14, True),
    "crossover": (12, False),
    "spin": (12, False),
    "shamgod": (12, False),
    "behind": (12, False),
    "jumpshot": (10, False),
    "dunk": (8, False),
    "defense": (8, True),
}

TEAMS = {
    # "home" = the player (orange), "away" = defenders (charcoal)
    "home": dict(jersey=(236, 84, 40), trim=(255, 255, 255), shorts=(34, 34, 40), shoe=(255, 255, 255),
                 rim=(255, 210, 180), hair=(30, 22, 30), band=(255, 255, 255)),
    "away": dict(jersey=(52, 54, 64), trim=(236, 84, 40), shorts=(24, 24, 30), shoe=(200, 204, 214),
                 rim=(200, 210, 230), hair=(24, 20, 28), band=(236, 84, 40)),
}
SKINS = [(236, 178, 136), (124, 82, 58)]
OUTLINE = (22, 14, 36)

# ----------------------------------------------------------------------------- tiny vector helpers


def add(a, b): return (a[0] + b[0], a[1] + b[1], a[2] + b[2])
def sub(a, b): return (a[0] - b[0], a[1] - b[1], a[2] - b[2])
def mul(a, k): return (a[0] * k, a[1] * k, a[2] * k)
def dot(a, b): return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
def norm(a): return math.sqrt(dot(a, a))
def lerp(a, b, t): return a + (b - a) * t
def lerpv(a, b, t): return tuple(lerp(x, y, t) for x, y in zip(a, b))
def smooth(t): t = max(0.0, min(1.0, t)); return t * t * (3 - 2 * t)
def clamp(v, lo, hi): return max(lo, min(hi, v))


def mix(c1, c2, t): return tuple(int(lerp(a, b, t)) for a, b in zip(c1, c2))
def shade_of(c): return mix(c, (30, 12, 80), 0.38)
def light_of(c): return mix(c, (255, 250, 230), 0.26)


def ik2(a, target, l1, l2, pole):
    """Two-bone IK: returns (mid_joint, end_effector)."""
    d = sub(target, a)
    dist = norm(d)
    maxd = l1 + l2 - 0.05
    if dist > maxd:
        d = mul(d, maxd / dist)
        dist = maxd
    if dist < 1e-3:
        return add(a, (0, -l1, 0)), add(a, d)
    direction = mul(d, 1.0 / dist)
    aa = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist)
    h = math.sqrt(max(l1 * l1 - aa * aa, 0.0))
    pp = sub(pole, mul(direction, dot(pole, direction)))
    n = norm(pp)
    pp = mul(pp, 1.0 / n) if n > 1e-4 else (0, 0, 1)
    mid = add(add(a, mul(direction, aa)), mul(pp, h))
    return mid, add(a, d)


# ----------------------------------------------------------------------------- poses
BASE = dict(crouch=0.0, lean=0.10, twist=0.0, sway=0.0, px=0.0, spin=0.0,
            fA=(7, 0, 0), fB=(-7, 0, 0), hA=(15, 33, 3), hB=(-15, 33, 3), hipyaw=0.0, pelvis_lift=0.0)


def P(**kw):
    d = dict(BASE)
    d.update(kw)
    return d


def kf(keys, t):
    """Interpolate between (time, pose) keyframes."""
    if t <= keys[0][0]:
        return keys[0][1]
    for (t0, p0), (t1, p1) in zip(keys, keys[1:]):
        if t <= t1:
            k = smooth((t - t0) / (t1 - t0))
            return {n: (lerpv(p0[n], p1[n], k) if isinstance(p0[n], tuple) else lerp(p0[n], p1[n], k)) for n in p0}
    return keys[-1][1]


def pose_for(anim, t):
    s, c, tau = math.sin, math.cos, math.tau
    if anim == "idle":
        b = s(tau * t)
        return P(crouch=3 + 1.2 * b, lean=0.10, fA=(8, 0, 1), fB=(-8, 0, -1),
                 hA=(15, 33 + b, 4), hB=(-11, 26 + 2 * b, 13))
    if anim == "dribble":
        hy = 27 - 11 * c(tau * (t - 0.04))
        return P(crouch=6, lean=0.2, sway=0.05 * s(tau * t), fA=(9, 0, 3), fB=(-9, 0, -3),
                 hA=(16, 46, 12), hB=(-12, hy, 15))
    if anim == "sprint":
        ph = tau * t
        return P(crouch=4 + 2 * abs(s(ph)), lean=0.38, twist=0.22 * s(ph),
                 fA=(5, max(0, c(ph)) * 11, 15 * s(ph)), fB=(-5, max(0, -c(ph)) * 11, -15 * s(ph)),
                 hA=(14, 42 + 3 * s(ph), 4 - 10 * s(ph)), hB=(-13, 27 - 9 * c(2 * ph), 16))
    if anim == "crossover":
        k = smooth(t)
        hx = lerp(-14, 16, k)
        hy = 25 - 8 * s(math.pi * k)
        ball = (hx, hy, 17)
        guard = (lerp(18, -16, k), 44, 8)
        hA, hB = (ball, guard) if k >= 0.5 else (guard, ball)
        return P(crouch=9, lean=0.25, sway=lerp(-0.2, 0.2, k), px=lerp(-3, 3, k),
                 fA=(11, 0, lerp(0, 5, k)), fB=(-11, 0, lerp(5, 0, k)), hA=hA, hB=hB)
    if anim == "spin":
        return P(crouch=5 + 4 * s(math.pi * t), lean=0.18, spin=tau * t,
                 fA=(8, 0, 2), fB=(-8, 0, -2), hA=(19, 40, 6), hB=(-12, 30, 14))
    if anim == "shamgod":
        if t < 0.45:
            k = smooth(t / 0.45)
            hB = (-16, lerp(20, 48, k), 20)
            hA = (14, 48, 10)
        else:
            k = smooth((t - 0.45) / 0.55)
            hA = (lerp(20, -14, k), 30 - 10 * s(math.pi * k), 22)
            hB = (-18, 40, 10)
        return P(crouch=lerp(7, 10, t), lean=lerp(0.12, 0.38, t), sway=lerp(0.05, -0.16, t),
                 fA=(10, 0, 4), fB=(-10, 0, -3), hA=hA, hB=hB)
    if anim == "behind":
        hx = -12 + 24 * smooth(t)
        hz = 14 - 30 * s(math.pi * t)
        hy = 30 + 6 * s(math.pi * t)
        ball = (hx, hy, hz)
        other = (16, 40, 8)
        hA, hB = (ball, other) if t >= 0.5 else (other, ball)
        return P(crouch=8, lean=0.3, twist=0.6 * s(math.pi * t), fA=(10, 0, 5), fB=(-10, 0, -4), hA=hA, hB=hB)
    if anim == "jumpshot":
        keys = [
            (0.0, P(crouch=10, lean=0.22, fA=(8, 0, 1), fB=(-8, 0, -1), hA=(6, 44, 14), hB=(-6, 44, 14))),
            (0.2, P(crouch=4, lean=0.06, pelvis_lift=6, fA=(7, 4, 1), fB=(-7, 4, -1), hA=(6, 66, 12), hB=(-5, 66, 12))),
            (0.45, P(crouch=0, lean=0.0, pelvis_lift=20, fA=(7, 14, -3), fB=(-7, 14, -5), hA=(8, 92, 8), hB=(-3, 100, 8))),
            (0.7, P(crouch=0, lean=0.04, pelvis_lift=22, fA=(7, 16, -6), fB=(-7, 15, -8), hA=(8, 90, 10), hB=(-3, 103, 15))),
            (1.0, P(crouch=5, lean=0.1, pelvis_lift=0, fA=(8, 0, 1), fB=(-8, 0, -1), hA=(12, 56, 10), hB=(-8, 50, 14))),
        ]
        return kf(keys, t)
    if anim == "dunk":
        keys = [
            (0.0, P(crouch=10, lean=0.3, fA=(9, 0, 3), fB=(-9, 0, -3), hA=(8, 40, 14), hB=(-8, 40, 14))),
            (0.25, P(crouch=2, lean=0.1, pelvis_lift=8, fA=(8, 6, 2), fB=(-8, 6, -3), hA=(7, 72, 10), hB=(-6, 72, 10))),
            (0.5, P(crouch=0, lean=0.02, pelvis_lift=22, fA=(8, 14, 6), fB=(-8, 10, -4), hA=(9, 100, 10), hB=(-8, 108, -4))),
            (0.75, P(crouch=0, lean=0.22, pelvis_lift=22, fA=(8, 15, 4), fB=(-8, 12, -3), hA=(11, 92, 12), hB=(-4, 108, 20))),
            (1.0, P(crouch=6, lean=0.12, pelvis_lift=2, fA=(9, 0, 2), fB=(-9, 0, -2), hA=(13, 52, 10), hB=(-12, 52, 10))),
        ]
        return kf(keys, t)
    if anim == "defense":
        b = s(tau * t)
        return P(crouch=10, lean=0.14, px=2 * b, fA=(12, 0, 2 + b), fB=(-12, 0, -2 - b),
                 hA=(23, 46 + 3 * b, 9), hB=(-23, 46 - 3 * b, 9))
    raise ValueError(anim)


# ----------------------------------------------------------------------------- character renderer
THIGH, SHIN, UARM, FARM, TORSO = 18.0, 18.0, 13.0, 12.0, 22.0


def rot_y(p, a):
    ca, sa = math.cos(a), math.sin(a)
    return (p[0] * ca + p[2] * sa, p[1], -p[0] * sa + p[2] * ca)


class Part:
    def __init__(self, depth, fn):
        self.depth, self.fn = depth, fn


def draw_character(anim, t, dir_deg, team, skin):
    """Render one RGBA frame of the character."""
    pose = pose_for(anim, t)
    yaw = math.radians(dir_deg) + pose["spin"]
    pal = TEAMS[team]
    jersey, trim, shorts, shoe = pal["jersey"], pal["trim"], pal["shorts"], pal["shoe"]
    hair, band = pal["hair"], pal["band"]

    # ---- build 3D skeleton (body space: x = screen-right when facing viewer, y up, z forward)
    lean = pose["lean"]
    pelvis = (pose["px"], 37.0 - pose["crouch"] + pose["pelvis_lift"], 0.0)
    sc_off = (-math.sin(pose["sway"]) * TORSO, math.cos(lean) * TORSO, math.sin(lean) * TORSO)
    sc = add(pelvis, sc_off)
    tw = pose["twist"]
    sh_vec = (10 * math.cos(tw), -1.5, -10 * math.sin(tw))
    shA, shB = add(sc, sh_vec), add(sc, (-sh_vec[0], sh_vec[1], -sh_vec[2]))
    hy = pose["hipyaw"]
    hipA, hipB = add(pelvis, (5.5, -1, 0)), add(pelvis, (-5.5, -1, 0))
    head = add(sc, (0, 13.0 * math.cos(lean * 0.5), 13.0 * math.sin(lean * 0.5) + 1))

    kneeA, ankA = ik2(hipA, add((0, 0, 0), pose["fA"]) if False else (pose["fA"][0], pose["fA"][1] + 3.0, pose["fA"][2]), THIGH, SHIN, (0.1, 0, 1))
    kneeB, ankB = ik2(hipB, (pose["fB"][0], pose["fB"][1] + 3.0, pose["fB"][2]), THIGH, SHIN, (-0.1, 0, 1))
    toeA = add(ankA, (math.sin(hy) * 7, -3, math.cos(hy) * 7))
    toeB = add(ankB, (math.sin(hy) * 7, -3, math.cos(hy) * 7))
    heelA, heelB = add(ankA, (0, -2.5, -2.5)), add(ankB, (0, -2.5, -2.5))
    elA, handA = ik2(shA, pose["hA"], UARM, FARM, (0.5, -1, -0.45))
    elB, handB = ik2(shB, pose["hB"], UARM, FARM, (-0.5, -1, -0.45))

    sinv, cosv = math.sin(yaw), math.cos(yaw)

    def V(p):
        q = rot_y(p, yaw)
        return (FW / 2 + q[0], FEET_Y - q[1]), q[2]

    img = Image.new("RGBA", (FW, FH), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def cap(a, b, r, col, hi=True):
        ax, ay = a
        bx, by = b

        def stamp(off, rr, cc):
            ox, oy = off
            x0, y0, x1, y1 = ax + ox, ay + oy, bx + ox, by + oy
            dx, dy = x1 - x0, y1 - y0
            ln = math.hypot(dx, dy)
            if ln > 0.01:
                nx, ny = -dy / ln * rr, dx / ln * rr
                d.polygon([(x0 + nx, y0 + ny), (x1 + nx, y1 + ny), (x1 - nx, y1 - ny), (x0 - nx, y0 - ny)], fill=cc)
            d.ellipse([x0 - rr, y0 - rr, x0 + rr, y0 + rr], fill=cc)
            d.ellipse([x1 - rr, y1 - rr, x1 + rr, y1 + rr], fill=cc)
        stamp((0, 0), r, shade_of(col))
        stamp((-0.9, -0.7), max(r - 1.1, 0.8), col)
        if hi and r > 2.2:
            stamp((-1.5, -1.3), max(r * 0.38, 0.8), light_of(col))

    parts = []

    def add_part(points3, fn):
        pts = [V(p) for p in points3]
        depth = sum(z for _, z in pts) / len(pts)
        parts.append(Part(depth, lambda: fn([pp for pp, _ in pts])))

    # legs: thigh (skin) + shorts leg + shin + sock + shoe
    for hip, knee, ank, toe, heel in ((hipA, kneeA, ankA, toeA, heelA), (hipB, kneeB, ankB, toeB, heelB)):
        add_part([hip, knee], lambda p: cap(p[0], p[1], 4.4, skin))
        add_part([hip, knee], lambda p, h=hip, k=knee: cap(p[0], (lerp(p[0][0], p[1][0], 0.62), lerp(p[0][1], p[1][1], 0.62)), 5.4, shorts))
        add_part([knee, ank], lambda p: cap(p[0], p[1], 3.4, skin))
        add_part([ank, toe, heel], lambda p: cap(p[2], p[1], 3.6, shoe))
        add_part([ank, toe], lambda p: d.line([p[0], p[1]], fill=trim, width=1))
    # waist
    add_part([hipA, hipB], lambda p: cap(p[0], p[1], 5.6, shorts))

    # torso (polygon + padding for side views)
    pad = 1.0 + 5.0 * abs(sinv)
    t_pts = [shA, shB, hipB, hipA]

    def torso(p):
        sA, sB, hB_, hA_ = p
        left, right = (sB, hB_), (sA, hA_)
        if sA[0] < sB[0]:
            left, right = (sA, hA_), (sB, hB_)
        poly = [(left[0][0] - pad, left[0][1] - 2), (right[0][0] + pad, right[0][1] - 2),
                (right[1][0] + pad * 0.8, right[1][1]), (left[1][0] - pad * 0.8, left[1][1])]
        d.polygon(poly, fill=shade_of(jersey))
        inner = [(x + (-0.9 if i in (0, 3) else -0.9), y - 0.6) for i, (x, y) in enumerate(poly)]
        inner = [(poly[0][0] + 0.2, poly[0][1] + 0.4), (poly[1][0] - 1.6, poly[1][1] + 0.4),
                 (poly[2][0] - 1.4, poly[2][1] - 0.4), (poly[3][0] + 0.2, poly[3][1] - 0.4)]
        d.polygon(inner, fill=jersey)
        # trim stripe + collar
        d.line([(poly[0][0] + 1, poly[0][1] + 1), (poly[1][0] - 1, poly[1][1] + 1)], fill=trim, width=1)
        mx = (poly[3][0] + poly[2][0]) / 2
        d.line([(poly[3][0] + 0.5, poly[3][1] - 2), (poly[2][0] - 0.5, poly[2][1] - 2)], fill=trim, width=1)
        d.line([(poly[0][0] + 0.5, poly[0][1] + 2), (poly[3][0] + 0.5, poly[3][1] - 1)], fill=light_of(jersey), width=1)
        _ = mx
    add_part(t_pts, torso)

    # arms
    for sh, el, hand in ((shA, elA, handA), (shB, elB, handB)):
        add_part([sh, el], lambda p: cap(p[0], p[1], 3.4, skin))
        add_part([el, hand], lambda p: cap(p[0], p[1], 2.8, skin))
        add_part([hand], lambda p: d.ellipse([p[0][0] - 2.6, p[0][1] - 2.6, p[0][0] + 2.6, p[0][1] + 2.6], fill=skin))
        add_part([el, hand], lambda p: cap(p[0], (lerp(p[0][0], p[1][0], 0.12), lerp(p[0][1], p[1][1], 0.12)), 3.0, trim, False))

    # head
    face_depth = math.cos(yaw)       # >0 => face visible
    face_x = math.sin(yaw)

    def head_draw(p):
        cx, cy = p[0]
        r = 8.0
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=shade_of(skin))
        d.ellipse([cx - r + 0.8, cy - r + 0.6, cx + r - 1.2, cy + r - 1.2], fill=skin)
        d.ellipse([cx - r + 2.2, cy - r + 2.0, cx - 1, cy], fill=light_of(skin))
        if face_depth < -0.3:                     # back of head: all hair
            d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=shade_of(hair))
            d.ellipse([cx - r + 0.8, cy - r + 0.6, cx + r - 1.2, cy + r - 1.2], fill=hair)
        else:                                      # hair cap
            d.pieslice([cx - r - 0.5, cy - r - 1.2, cx + r + 0.5, cy + r - 0.5], 180, 360, fill=hair)
            if abs(face_x) > 0.55:                 # side: hair covers the back of the head
                sgn = -1 if face_x > 0 else 1
                d.ellipse([cx + sgn * 2 - 4, cy - 6, cx + sgn * 2 + 4 + sgn * 4, cy + 1], fill=hair)
        # headband
        d.line([(cx - r + 0.5, cy - 2.2), (cx + r - 0.5, cy - 2.2)], fill=band, width=2)
        if face_depth > 0.2:
            fx = cx + face_x * 4.2
            sp = 2.6 * face_depth
            eye = (24, 16, 40)
            d.point([(fx - sp, cy + 0.8), (fx + sp, cy + 0.8)], fill=eye)
            d.point([(fx - sp, cy + 1.8), (fx + sp, cy + 1.8)], fill=(255, 255, 255))
            d.line([(fx - 1.2 * face_depth, cy + 4.6), (fx + 1.2 * face_depth, cy + 4.6)], fill=shade_of(skin), width=1)
    add_part([head], head_draw)

    parts.sort(key=lambda p: p.depth)
    for part in parts:
        part.fn()

    # ---- outline + rim light
    alpha = img.split()[3].point(lambda v: 255 if v > 0 else 0)
    rim_mask = ImageChops.subtract(alpha, ImageChops.offset(alpha, -1, 0))
    rim_mask = ImageChops.multiply(rim_mask, ImageChops.offset(alpha, 0, 0))
    rim_img = Image.new("RGBA", img.size, pal["rim"] + (255,))
    base = Image.composite(rim_img, img, rim_mask.point(lambda v: 150 if v > 0 else 0))
    base.putalpha(alpha)
    dil = alpha.filter(ImageFilter.MaxFilter(3))
    outline_mask = ImageChops.subtract(dil, alpha)
    out = Image.new("RGBA", img.size, OUTLINE + (255,))
    out.putalpha(outline_mask)
    return Image.alpha_composite(out, base)


def make_player_sheet(team, skin_idx, atlas_players=None):
    sheet = Image.new("RGBA", (FW * FRAMES * len(DIRS), FH * len(ANIMS)), (0, 0, 0, 0))
    frames = {}
    for row, anim in enumerate(ANIMS):
        for di, deg in enumerate(DIRS):
            for f in range(FRAMES):
                t = f / FRAMES if ANIMS[anim][1] else f / (FRAMES - 1)
                fr = draw_character(anim, t, deg, team, SKINS[skin_idx])
                x, y = (di * FRAMES + f) * FW, row * FH
                sheet.paste(fr, (x, y))
                frames[f"{anim}_{di}_{f}"] = {"x": x, "y": y, "w": FW, "h": FH}
    return sheet, frames


# ----------------------------------------------------------------------------- ball / shadow
def make_ball():
    W, H = 128, 64
    img = Image.new("RGB", (W, H), (222, 108, 28))
    d = ImageDraw.Draw(img)
    rnd = random.Random(5)
    for _ in range(420):                                   # pebble texture
        x, y = rnd.randrange(W), rnd.randrange(H)
        d.point([(x, y)], fill=(196, 90, 20) if rnd.random() < 0.6 else (240, 132, 44))
    seam = (28, 18, 20)
    d.line([(0, H // 2), (W, H // 2)], fill=seam, width=2)
    for x in (0, W // 2, W - 1):
        d.line([(x, 0), (x, H)], fill=seam, width=2)
    for sgn in (1, -1):
        pts = []
        for x in range(W):
            lon = 2 * math.pi * x / W
            lat = math.atan(math.tan(math.radians(58)) * math.sin(lon) * sgn)
            pts.append((x, H / 2 - lat * (H / math.pi)))
        d.line(pts, fill=seam, width=2)
    return img


def make_shadow():
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for r, a in ((30, 70), (22, 70), (14, 80)):
        d.ellipse([32 - r, 32 - r, 32 + r, 32 + r], fill=(0, 0, 0, a))
    return img


# ----------------------------------------------------------------------------- fx sheet
def fx_fire(f):
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    ph = f / 8 * math.tau
    layers = [(1.0, (226, 52, 20, 235)), (0.78, (255, 140, 30, 245)), (0.52, (255, 214, 80, 250)), (0.28, (255, 250, 200, 255))]
    for scale, col in layers:
        base_y, rx = 60, 17 * scale
        height = 50 * scale + 3 * math.sin(ph * 2 + scale * 3)
        left, right = [], []
        for i in range(0, 15):
            u = i / 14
            hw = rx * (1 - u) ** 0.75 * (1 + 0.12 * math.sin(ph + u * 5))
            cx = 32 + 5 * math.sin(ph + u * 4 + scale) * u
            y = base_y - height * u
            left.append((cx - hw, y))
            right.append((cx + hw, y))
        d.polygon(left + right[::-1], fill=col)
    return img


def fx_shockwave(f):
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    k = f / 7
    r = 5 + 26 * k ** 0.7
    th = max(2, int(7 * (1 - k)))
    a = int(255 * (1 - k * k))
    d.ellipse([32 - r, 32 - r, 32 + r, 32 + r], outline=(90, 200, 255, a), width=th + 2)
    d.ellipse([32 - r + 1, 32 - r + 1, 32 + r - 1, 32 + r - 1], outline=(255, 255, 255, a), width=max(1, th - 1))
    r2 = r * 0.78
    d.ellipse([32 - r2, 32 - r2, 32 + r2, 32 + r2], outline=(255, 70, 190, int(a * 0.7)), width=max(1, th // 2))
    return img


def fx_spark(f):
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    s = 29 * (1 - f / 9)
    ang = f * 0.2
    pts = []
    for i in range(8):
        r = s if i % 2 == 0 else s * 0.22
        a = ang + i * math.pi / 4
        pts.append((32 + r * math.cos(a), 32 + r * math.sin(a)))
    d.polygon(pts, fill=(255, 245, 200, 255))
    c = s * 0.35
    d.ellipse([32 - c, 32 - c, 32 + c, 32 + c], fill=(255, 255, 255, 255))
    return img


def fx_glow(f):
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cols = [(255, 150, 40), (90, 220, 255)]
    base = cols[0 if f < 4 else 1]
    pulse = 1 + 0.08 * math.sin(f * 1.7)
    for r, a in ((30, 35), (24, 55), (18, 90), (11, 150), (6, 240)):
        r *= pulse
        d.ellipse([32 - r, 32 - r, 32 + r, 32 + r], fill=base + (a,))
    return img


def make_fx():
    cell = 128
    sheet = Image.new("RGBA", (cell * 8, cell * 4), (0, 0, 0, 0))
    rows = [fx_fire, fx_shockwave, fx_spark, fx_glow]
    for r, fn in enumerate(rows):
        for f in range(8):
            sheet.paste(fn(f).resize((cell, cell), Image.NEAREST), (f * cell, r * cell))
    return sheet, {"cell": cell, "cols": 8, "rows": {"fire": 0, "shockwave": 1, "spark": 2, "glow": 3}}


# ----------------------------------------------------------------------------- main
def main():
    os.makedirs(OUT, exist_ok=True)
    atlas = {"version": 1}
    sheets = []
    frames = None
    for team in ("home", "away"):
        for si in range(len(SKINS)):
            sheet, frames = make_player_sheet(team, si)
            name = f"players_{team}_{si}.png"
            sheet.save(os.path.join(OUT, name), optimize=True)
            sheets.append({"team": team, "skin": si, "file": name})
            print("wrote", name, sheet.size)
    atlas["players"] = {
        "frame": {"w": FW, "h": FH}, "feetY": FEET_Y, "pixelsPerMeter": PX_PER_M,
        "sheet": {"w": FW * FRAMES * len(DIRS), "h": FH * len(ANIMS)},
        "dirs": DIRS, "framesPerAnim": FRAMES, "sheets": sheets,
        "anims": {n: {"row": i, "fps": v[0], "loop": v[1], "frames": FRAMES} for i, (n, v) in enumerate(ANIMS.items())},
        "frames": frames,
    }
    make_ball().save(os.path.join(OUT, "ball.png"))
    make_shadow().save(os.path.join(OUT, "shadow.png"))
    fx, fxmeta = make_fx()
    fx.save(os.path.join(OUT, "fx.png"))
    atlas["fx"] = dict(fxmeta, file="fx.png", sheet={"w": fx.width, "h": fx.height})
    atlas["textures"] = {"ball": {"file": "ball.png"}, "shadow": {"file": "shadow.png"}}
    with open(os.path.join(OUT, "atlas.json"), "w") as fh:
        json.dump(atlas, fh)
    print("wrote atlas.json", len(frames), "frames/sheet")


if __name__ == "__main__":
    main()
