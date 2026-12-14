"""Render the showcase source photo: a glossy ceramic vase on a cluttered studio backdrop.
Everything is generated here, so the website's images are ours to publish.
Usage: python scripts/make-showcase-photo.py <out.png>"""
import sys
import numpy as np
from PIL import Image, ImageFilter

W, H = 2400, 1600
rng = np.random.default_rng(7)
y, x = np.mgrid[0:H, 0:W].astype(np.float32)

# Backdrop: warm wall with blurred shapes (a busy scene, so Select Subject has work to do).
bg = np.zeros((H, W, 3), np.float32)
bg[..., 0] = 0.55 + 0.20 * (y / H)
bg[..., 1] = 0.47 + 0.15 * (y / H)
bg[..., 2] = 0.40 + 0.08 * (y / H)
for _ in range(60):
    cx, cy, r = rng.uniform(0, W), rng.uniform(0, H * 0.8), rng.uniform(40, 220)
    col = rng.uniform(0.25, 0.9, 3)
    m = np.clip(1 - ((x - cx) ** 2 + (y - cy) ** 2) / r**2, 0, 1) ** 0.6
    bg = bg * (1 - 0.35 * m[..., None]) + col * 0.35 * m[..., None]
table = y > H * 0.78
bg[table] = bg[table] * 0.55 + np.array([0.32, 0.22, 0.16]) * 0.45
bgimg = Image.fromarray((np.clip(bg, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(18))
bg = np.asarray(bgimg).astype(np.float32) / 255

# Vase: a lathe profile, shaded like glazed ceramic.
cx, top, bottom = W * 0.5, H * 0.12, H * 0.86
t = np.clip((y - top) / (bottom - top), 0, 1)
radius = 120 + 330 * np.sin(np.pi * (0.15 + 0.75 * t)) ** 1.6 - 90 * np.exp(-((t - 0.08) / 0.07) ** 2)
inside = (np.abs(x - cx) < radius) & (y > top) & (y < bottom)
u = np.clip((x - cx) / np.maximum(radius, 1), -1, 1)
nz = np.sqrt(np.clip(1 - u**2, 0, 1))
light = np.array([-0.5, -0.45, 0.74]); light /= np.linalg.norm(light)
diff = np.clip(u * light[0] + nz * light[2] + (-0.2) * light[1], 0, 1)
spec = np.clip(u * -0.35 + nz * 0.94, 0, 1) ** 60
glaze = np.stack([0.10 + 0.05 * t, 0.36 + 0.18 * t, 0.42 + 0.10 * t], -1)  # teal glaze
band = (np.abs(t - 0.55) < 0.025)
glaze[band] = [0.85, 0.62, 0.22]
vase = glaze * (0.25 + 0.85 * diff[..., None]) + spec[..., None] * 0.9
img = bg.copy()
img[inside] = vase[inside]

# Soft contact shadow on the table.
sh = np.exp(-(((x - cx - 60) / 420) ** 2 + ((y - bottom - 10) / 28) ** 2))
img *= (1 - 0.45 * sh * ~inside)[..., None]
noise = rng.normal(0, 0.012, img.shape)
Image.fromarray((np.clip(img + noise, 0, 1) * 255).astype(np.uint8)).save(sys.argv[1])
print("wrote", sys.argv[1])
