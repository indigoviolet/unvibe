#!/usr/bin/env python3
"""Side-by-side composites: mockup (left) vs build tour frame (right), per state.
Usage: ./sidebyside.py  (run from docs/mockups/466/)
Inputs: mockup b3-<state>.png here; build submit-<frame>.png from packages/web/visual-tour/.
Output: /home/venky/dev/unvibe/test-results/466-build/sbs-<state>.png
"""
import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
BUILD_SHOTS = "/home/venky/.paseo/worktrees/20ucjyap/mock-466-pr-tab-submit/packages/web/visual-tour"
OUT = "/home/venky/dev/unvibe/test-results/466-build"

STATES = [
    ("empty", "b3-empty.png", "submit-empty-1440-light.png"),
    ("pending", "b3-pending.png", "submit-pending-1440-light.png"),
    ("menu-open", "b3-menu-open.png", "submit-menu-1440-light.png"),
    ("submitting", "b3-submitting.png", "submit-submitting-1440-light.png"),
    ("submitted", "b3-submitted.png", "submit-submitted-1440-light.png"),
    ("failed", "b3-failed.png", "submit-failed-1440-light.png"),
]

os.makedirs(OUT, exist_ok=True)
ok = True
for state, mock_name, build_name in STATES:
    mock_path = os.path.join(HERE, mock_name)
    build_path = os.path.join(BUILD_SHOTS, build_name)
    if not os.path.exists(mock_path):
        print(f"missing mockup {mock_path}")
        ok = False
        continue
    if not os.path.exists(build_path):
        print(f"missing build frame {build_path} (run the tour frames first)")
        ok = False
        continue
    mock = Image.open(mock_path).convert("RGB")
    build = Image.open(build_path).convert("RGB")
    h = max(mock.height, build.height)
    def scale(im):
        w = round(im.width * h / im.height)
        return im.resize((w, h))
    mock, build = scale(mock), scale(build)
    gap = 8
    canvas = Image.new("RGB", (mock.width + gap + build.width, h), "white")
    canvas.paste(mock, (0, 0))
    canvas.paste(build, (mock.width + gap, 0))
    out = os.path.join(OUT, f"sbs-{state}.png")
    canvas.save(out)
    print("wrote", out)
sys.exit(0 if ok else 1)
