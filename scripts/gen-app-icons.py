#!/usr/bin/env python3
"""Generates all app icon images from `scripts/app-icons.json`.

For each color variant it writes the macOS shape (squircle with margin and
shadow, 1024 and 512 px), the full-canvas square (256 px) and a 96 px preview.
It also rebuilds the bundled icons and the site images in the default variant.

Run: `pnpm icons` (needs Pillow, numpy and the Tauri CLI; `iconutil` is
optional, Pillow writes the icns file without it).
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# --- canvas geometry (Apple macOS template) -------------------------------

CANVAS = 1024
BODY = 824  # shape side; margin = (CANVAS - BODY) / 2 = 100
SQUIRCLE_N = 5.0  # superellipse exponent; matched to system icons
SS = 4  # supersampling factor for rasterization

# --- colors --------------------------------------------------------------

DEFAULT_ID = "slate-blue"
GLYPH_COLOR = (255, 255, 255)
EDGE_OPACITY = 0.6  # graph edges are lighter than nodes, as in the original icon

# --- shadow --------------------------------------------------------------

SHADOW_OFFSET = 10
SHADOW_BLUR = 12
SHADOW_OPACITY = 0.22

# --- glyph: graph of three nodes -----------------------------------------
# Coordinates come from the previous icon (in a 512x512 coordinate system).

NODES = [
    ((149.5, 163.0), 62.0),
    ((368.5, 153.5), 42.0),
    ((358.0, 348.0), 65.5),
]
EDGES = [(0, 1), (0, 2)]
EDGE_WIDTH = 17.0
GLYPH_SOURCE_BOX = (87.5, 101.0, 423.5, 413.5)  # glyph bounds in the same coordinates
GLYPH_WIDTH_RATIO = 0.66  # part of the shape width that the glyph takes

ICNS_SIZES = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]


def squircle_mask(body: int, rounded: bool = True) -> Image.Image:
    """Shape mask: superellipse |x/a|^n + |y/a|^n <= 1, antialiased."""
    size = CANVAS * SS
    half = body * SS / 2.0
    axis = np.arange(size, dtype=np.float64) + 0.5 - size / 2.0
    norm = np.abs(axis / half) ** (SQUIRCLE_N if rounded else 1000.0)
    inside = (norm[None, :] + norm[:, None]) <= 1.0
    mask = Image.fromarray((inside * 255).astype("uint8"), mode="L")
    # Box averaging gives the true pixel coverage.
    return mask.resize((CANVAS, CANVAS), Image.BOX)


def hex_color(value: str) -> tuple[int, int, int]:
    return tuple(int(value[i : i + 2], 16) for i in (1, 3, 5))


def gradient_fill(top_color: str, bottom_color: str) -> Image.Image:
    t = np.linspace(0.0, 1.0, CANVAS)[:, None]
    top = np.array(hex_color(top_color), dtype=np.float64)[None, :]
    bottom = np.array(hex_color(bottom_color), dtype=np.float64)[None, :]
    column = top * (1.0 - t) + bottom * t
    plane = np.repeat(column[:, None, :], CANVAS, axis=1)
    return Image.fromarray(plane.round().astype("uint8"), mode="RGB")


def glyph_alpha(body: int) -> Image.Image:
    """Glyph alpha: edges are semi-transparent, nodes are opaque."""
    x0, y0, x1, y1 = GLYPH_SOURCE_BOX
    scale = (body * GLYPH_WIDTH_RATIO) / (x1 - x0)
    cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0

    def place(point: tuple[float, float]) -> tuple[float, float]:
        px, py = point
        return (
            ((px - cx) * scale + CANVAS / 2.0) * SS,
            ((py - cy) * scale + CANVAS / 2.0) * SS,
        )

    size = CANVAS * SS
    edges = Image.new("L", (size, size), 0)
    nodes = Image.new("L", (size, size), 0)
    edge_draw = ImageDraw.Draw(edges)
    node_draw = ImageDraw.Draw(nodes)

    for a, b in EDGES:
        edge_draw.line(
            [place(NODES[a][0]), place(NODES[b][0])],
            fill=255,
            width=round(EDGE_WIDTH * scale * SS),
        )
    for center, radius in NODES:
        px, py = place(center)
        r = radius * scale * SS
        node_draw.ellipse([px - r, py - r, px + r, py + r], fill=255)

    merged = np.maximum(
        np.asarray(edges, dtype=np.float64) * EDGE_OPACITY,
        np.asarray(nodes, dtype=np.float64),
    )
    glyph = Image.fromarray(merged.round().astype("uint8"), mode="L")
    return glyph.resize((CANVAS, CANVAS), Image.BOX)


def render_body(variant: dict, body: int, shadow: bool, rounded: bool = True) -> Image.Image:
    body_mask = squircle_mask(body, rounded)

    icon = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    icon.paste(gradient_fill(variant["top"], variant["bottom"]), (0, 0), body_mask)

    glyph = Image.new("RGBA", (CANVAS, CANVAS), GLYPH_COLOR + (0,))
    glyph.putalpha(glyph_alpha(body))
    icon = Image.alpha_composite(icon, glyph)
    if not shadow:
        return icon

    shadow_alpha = Image.new("L", (CANVAS, CANVAS), 0)
    shadow_alpha.paste(body_mask, (0, SHADOW_OFFSET))
    shadow_alpha = shadow_alpha.filter(ImageFilter.GaussianBlur(SHADOW_BLUR))
    shadow_alpha = shadow_alpha.point(lambda v: round(v * SHADOW_OPACITY))
    layer = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    layer.putalpha(shadow_alpha)
    return Image.alpha_composite(layer, icon)


def render_macos(variant: dict) -> Image.Image:
    return render_body(variant, BODY, shadow=True)


def render_full(variant: dict) -> Image.Image:
    return render_body(variant, CANVAS, shadow=False, rounded=False)


def render_site(variant: dict) -> Image.Image:
    return render_body(variant, CANVAS, shadow=False)


def resized(image: Image.Image, size: int) -> Image.Image:
    return image.resize((size, size), Image.LANCZOS)


def save(image: Image.Image, path: Path, size: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    (resized(image, size) if size else image).save(path, optimize=True)


def write_variants(root: Path, variants: list[dict]) -> None:
    for variant in variants:
        macos = render_macos(variant)
        full = render_full(variant)
        folder = root / "src-tauri" / "icons" / "variants" / variant["id"]
        save(macos, folder / "macos.png")
        save(macos, folder / "macos-512.png", 512)
        save(full, folder / "full.png", 256)
        save(macos, root / "ui" / "public" / "app-icons" / f"{variant['id']}.png", 96)


def write_icns(icon: Image.Image, target: Path) -> None:
    if shutil.which("iconutil") is None:
        sizes = sorted({size for _, size in ICNS_SIZES})
        icon.save(target, format="ICNS", sizes=[(s, s) for s in sizes])
        return
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / "icon.iconset"
        iconset.mkdir()
        for name, size in ICNS_SIZES:
            resized(icon, size).save(iconset / name)
        subprocess.run(
            ["iconutil", "-c", "icns", str(iconset), "-o", str(target)],
            check=True,
        )


def write_bundled(root: Path, variant: dict) -> None:
    icons = root / "src-tauri" / "icons"
    with tempfile.TemporaryDirectory() as tmp:
        master = Path(tmp) / "master.png"
        output = Path(tmp) / "out"
        render_full(variant).save(master)
        subprocess.run(
            ["pnpm", "exec", "tauri", "icon", str(master), "--output", str(output)],
            check=True,
            cwd=root,
        )
        for source in output.rglob("*"):
            relative = source.relative_to(output)
            if source.is_file() and relative.as_posix() != "icon.icns":
                (icons / relative).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, icons / relative)
    macos = render_macos(variant)
    write_icns(macos, icons / "icon.icns")
    macos.save(icons / "icon-macos-1024.png")


def write_site(root: Path, variant: dict) -> None:
    site = render_site(variant)
    save(site, root / "site" / "public" / "logo.png", 256)
    save(site, root / "site" / "public" / "favicon.png", 32)


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    variants = json.loads((root / "scripts" / "app-icons.json").read_text())
    default = next(v for v in variants if v["id"] == DEFAULT_ID)

    write_variants(root, variants)
    write_bundled(root, default)
    write_site(root, default)
    print(f"done: {len(variants)} variants")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
