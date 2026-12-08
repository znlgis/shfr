#!/usr/bin/env python3
"""art-src/build-art.py — 千问原图 -> 游戏内 webp 素材

输入:
  art-src/raw/*.png    18 图标 + 4 头像（1024x1024）
  art-src/raw-b/*.png  B 档界面插画（1536x1024）
输出:
  src/art/<id>.webp            图标 256 / 头像 512
  src/art/bg_*.webp            界面插画（标题光晕 / 卡片纸纹 / S 评价光环）
  art-src/contact-sheet.png    22 张图标头像总览
  art-src/contact-sheet-b.png  B 档插画总览
Pillow 无 webp 编码器，用 cv2 编码。
"""
import sys, json, os
import numpy as np
import cv2
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, 'art-src', 'raw')
RAW_B = os.path.join(ROOT, 'art-src', 'raw-b')
OUT = os.path.join(ROOT, 'src', 'art')
os.makedirs(OUT, exist_ok=True)

ICONS = ['kui','qilin','bifang','xuanwu','lushu','wugong','zhen','mumei','xuanfeng','zheng',
         'jiuwei','jiaoren','chimei','wangliang','chiru','taotie','bashe','hundun']
PORTRAITS = ['t_bolt','t_leaf','t_ember','t_tide']

# 手选：夔牛取第三次重绘（单足无角）
PICK = {'kui': 'icon_kui-3.png'}

# 输出档位按「实际渲染像素」定，不按原图定（单文件版这些字节要 base64 内联，
# 多出来的像素会以 4/3 倍体积原样背负，见 build.mjs 的体积预算）。
#   图标：HUD / 选角卡片最大以 128 CSS px 渲染，DPR 2 需要 256 物理像素 —— 正好 256。
#   头像：选角大立绘以 256 CSS px 渲染，DPR 2 需要 512 物理像素 —— 正好 512。
# 因此这里**不降分辨率**，只把有损质量从 86 调到 74：86 档多出来的 12 万字节全是
# 人眼在 128/256 px 下分辨不出的高频细节，属于纯浪费。
ICON_SIZE = 256
PORT_SIZE = 512
ICON_Q = 74
PORT_Q = 74

# B 档界面插画: (源文件, 输出 id, 目标宽, 目标高, 质量, 遮罩)
#   遮罩: None=不透明；'ellipse'=椭圆径向淡出（标题光晕，避免整屏压暗）；
#         'circle'=圆形淡出（S 光环，避免方形底把卡片盖住）
#   两张叠加类插画都必须带 alpha，否则会盖住界面内容
#   渲染尺寸（70-ui.css）：标题光晕是 62% 屏高的半透明背景层（opacity .5 + 蒙版淡出），
#   1280 宽下约 1280x390 的可见区；S 光环 contain 在评级区、约 340 px。原来给的 1440x900 / 520x520
#   都超出了可见像素，降一档肉眼无差。
EXTRAS = [
    ('bg_title_glow.png', 'bg_title_glow', 1024, 640, 74, 'ellipse'),
    ('bg_card_texture.png', 'bg_card_texture', 512, 512, 74, None),
    ('bg_rank_s.png', 'bg_rank_s', 384, 384, 74, 'circle'),
]

def load(path):
    if not os.path.exists(path):
        raise SystemExit('missing: ' + path)
    return Image.open(path).convert('RGB')

def shrink(img, size):
    im = img.resize((size, size), Image.LANCZOS)
    return im.filter(ImageFilter.UnsharpMask(radius=1.2, percent=55, threshold=2))

def fit(img, w, h, square=False):
    """按目标比例居中裁切后缩放；square=True 时先裁成正方形"""
    sw, sh = img.size
    if square:
        side = min(sw, sh)
        left = (sw - side) // 2
        top = (sh - side) // 2
        img = img.crop((left, top, left + side, top + side))
        sw, sh = img.size
    target = w / h
    cur = sw / sh
    if cur > target:
        nw = int(round(sh * target))
        left = (sw - nw) // 2
        img = img.crop((left, 0, left + nw, sh))
    elif cur < target:
        nh = int(round(sw / target))
        top = (sh - nh) // 2
        img = img.crop((0, top, sw, top + nh))
    return img.resize((w, h), Image.LANCZOS)

def save_webp(im, out, quality):
    arr = np.array(im)
    if arr.ndim == 3 and arr.shape[2] == 4:
        enc = cv2.cvtColor(arr, cv2.COLOR_RGBA2BGRA)
    else:
        enc = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
    ok = cv2.imwrite(out, enc, [cv2.IMWRITE_WEBP_QUALITY, quality])
    if not ok:
        raise SystemExit('webp encode failed: ' + out)

def radial_alpha(im, mode):
    """给叠加插画加径向 alpha：中心不透明、边缘渐隐为全透明。

    采样坐标做椭圆归一化，标题光晕用宽椭圆（横向铺满、上下淡出），
    S 光环用正圆（方形底会露出来，必须裁成圆形）。
    """
    w, h = im.size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
    if mode == 'ellipse':
        # 中心略偏上，让光晕贴着标题区，四周大范围淡出
        cy = h * 0.36
        rx, ry = w * 0.62, h * 0.58
        fade_start = 0.34
    else:
        rx = ry = min(w, h) * 0.5
        fade_start = 0.78
    d = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
    a = np.clip((1.0 - d) / (1.0 - fade_start), 0.0, 1.0)
    a = a * a * (3 - 2 * a)          # smoothstep，边缘更柔
    rgba = np.dstack([np.array(im), (a * 255).astype(np.uint8)])
    return Image.fromarray(rgba, 'RGBA')

sizes = {}
tiles = []

# ---- 2D 图标 / 头像 ----
for cid in ICONS:
    src = PICK.get(cid, 'icon_' + cid + '.png')
    im = shrink(load(os.path.join(RAW, src)), ICON_SIZE)
    out = os.path.join(OUT, cid + '.webp')
    save_webp(im, out, ICON_Q)
    sizes[cid] = os.path.getsize(out)
    tiles.append(im)
for tid in PORTRAITS:
    im = shrink(load(os.path.join(RAW, 'portrait_' + tid + '.png')), PORT_SIZE)
    out = os.path.join(OUT, tid + '.webp')
    save_webp(im, out, PORT_Q)
    sizes[tid] = os.path.getsize(out)
    tiles.append(im.resize((170, 170), Image.LANCZOS))

# ---- B 档界面插画 ----
extra_kb = {}
extras_imgs = []
for src_name, eid, w, h, q, mask in EXTRAS:
    im = fit(load(os.path.join(RAW_B, src_name)), w, h, square=(eid != 'bg_title_glow'))
    if mask:
        im = radial_alpha(im, mask)
    out = os.path.join(OUT, eid + '.webp')
    save_webp(im, out, q)
    sizes[eid] = os.path.getsize(out)
    extra_kb[eid] = round(os.path.getsize(out) / 1024, 1)
    extras_imgs.append((eid, im))

# ---- 总览图 ----
cell = 160
sheet = Image.new('RGB', (1024, 1024), (250, 246, 238))
for i, im in enumerate(tiles):
    th = im if im.size[0] <= cell else im.resize((cell, cell), Image.LANCZOS)
    sheet.paste(th, ((i % 6) * (cell + 10) + 8, (i // 6) * (cell + 10) + 8))
sheet.save(os.path.join(ROOT, 'art-src', 'contact-sheet.png'))

sheet_b = Image.new('RGB', (1240, 400), (20, 28, 40))
x = 10
for item in extras_imgs:
    im = item[1]
    scale = 380 / im.size[1]
    th = im.resize((max(1, int(im.size[0] * scale)), 380), Image.LANCZOS)
    sheet_b.paste(th, (x, 10))
    x += th.size[0] + 10
sheet_b.save(os.path.join(ROOT, 'art-src', 'contact-sheet-b.png'))

icons_total = sum(v for k, v in sizes.items() if k not in extra_kb)
print(json.dumps({
    'icons_portraits': len([k for k in sizes if k not in extra_kb]),
    'icons_portraits_kb': round(icons_total / 1024, 1),
    'extras': extra_kb,
    'all_total_kb': round(sum(sizes.values()) / 1024, 1),
}, ensure_ascii=False))
