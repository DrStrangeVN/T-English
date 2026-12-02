#!/usr/bin/env python3
"""
Generate Option 01 (Cupertino Liquid Monolith — Media & Learning #F43F5E)
T-English app icons for macOS (.icns) and iOS/PWA (.png) from canonical PNG masters.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MACOS_DIR = ROOT / "macos-host"
PUBLIC_DIR = ROOT / "public"
ICONSET_DIR = MACOS_DIR / "AppIcon.iconset"
CANONICAL_MAC = MACOS_DIR / "AppIcon-Option01-1024.png"
CANONICAL_IOS = MACOS_DIR / "AppIcon-Option01-iOS-1024.png"


def sips_resize(src: Path, dst: Path, px: int) -> None:
    subprocess.run(
        ["sips", "-z", str(px), str(px), str(src), "--out", str(dst)],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def main() -> None:
    if not CANONICAL_MAC.exists():
        raise FileNotFoundError(f"Missing canonical Option 01 macOS icon: {CANONICAL_MAC}")
    ios_src = CANONICAL_IOS if CANONICAL_IOS.exists() else CANONICAL_MAC

    if ICONSET_DIR.exists():
        shutil.rmtree(ICONSET_DIR)
    ICONSET_DIR.mkdir(parents=True, exist_ok=True)

    mac_specs = [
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
    for filename, px in mac_specs:
        sips_resize(CANONICAL_MAC, ICONSET_DIR / filename, px)

    icns_path = MACOS_DIR / "AppIcon.icns"
    subprocess.run(["iconutil", "-c", "icns", str(ICONSET_DIR), "-o", str(icns_path)], check=True)
    shutil.rmtree(ICONSET_DIR)

    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    sips_resize(ios_src, PUBLIC_DIR / "apple-touch-icon.png", 180)
    sips_resize(CANONICAL_MAC, PUBLIC_DIR / "icon-192.png", 192)
    sips_resize(CANONICAL_MAC, PUBLIC_DIR / "icon-512.png", 512)
    print(f"Generated Option 01 {icns_path} and PNG icons in {PUBLIC_DIR}")


if __name__ == "__main__":
    main()
