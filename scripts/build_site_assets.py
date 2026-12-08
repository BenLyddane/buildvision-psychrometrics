"""Build local social metadata assets from the existing logo and bundled fonts.

Run with .venv/bin/python scripts/build_site_assets.py from the repository root.
"""

from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
import psychrolib
import resvg_py


ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
SCALE = 2
PRIMARY = "#3F31DE"


def font(size, semibold=False):
    weight = "Semibold" if semibold else "Regular"
    return ImageFont.truetype(str(ROOT / "data" / "fonts" / f"static-Inter-{weight}.ttf"), size * SCALE)


def svg_image(name, width):
    return Image.open(BytesIO(resvg_py.svg_to_bytes(svg_path=str(PUBLIC / name), width=width))).convert("RGBA")


def social_preview():
    image = Image.new("RGB", (1200 * SCALE, 630 * SCALE), "#F9FAFB")
    draw = ImageDraw.Draw(image)

    def box(bounds, **kwargs):
        draw.rectangle(tuple(round(v * SCALE) for v in bounds), **kwargs)

    def line(points, color, width=1):
        draw.line([(round(x * SCALE), round(y * SCALE)) for x, y in points], fill=color, width=width * SCALE)

    def label(position, text, size, color, semibold=False):
        draw.text(tuple(v * SCALE for v in position), text, font=font(size, semibold), fill=color)

    box((0, 0, 1200, 8), fill=PRIMARY)
    logo = svg_image("buildvision-full-color.svg", 320 * SCALE)
    image.paste(logo, (64 * SCALE, 64 * SCALE), logo)
    label((64, 211), "Psychrometrics", 64, "#111827", True)
    label((68, 315), "Air properties. Process charts.", 26, "#4B5563")
    label((68, 355), "HVAC calculations.", 26, "#4B5563")
    label((68, 532), "buildvisionpsychrometrics.com", 22, PRIMARY)

    bounds = tuple(v * SCALE for v in (724, 156, 1140, 476))
    draw.rounded_rectangle(bounds, radius=8 * SCALE, fill="#FFFFFF", outline="#E2E8F0", width=SCALE)
    label((748, 176), "PSYCHROMETRIC CHART", 14, "#64748B", True)
    left, top, width, height = 756, 224, 352, 200
    point = lambda temperature, ratio: (left + temperature / 45 * width, top + height - ratio / 0.03 * height)
    psychrolib.SetUnitSystem(psychrolib.SI)
    for t in range(0, 46, 5):
        line([point(t, 0), point(t, min(0.03, psychrolib.GetSatHumRatio(t, 101325)))], "#E2E8F0")
    for w in (0.005, 0.01, 0.015, 0.02, 0.025, 0.03):
        temperatures = [t / 10 for t in range(451) if psychrolib.GetSatHumRatio(t / 10, 101325) >= w]
        if temperatures:
            line([point(temperatures[0], w), point(45, w)], "#E2E8F0")
    for rh in (0.2, 0.4, 0.6, 0.8, 1.0):
        curve = []
        for i in range(451):
            t = i / 10
            ratio = psychrolib.GetHumRatioFromRelHum(t, rh, 101325)
            if ratio <= 0.03:
                curve.append(point(t, ratio))
        line(curve, "#ABBBFF" if rh < 1 else PRIMARY, 1 if rh < 1 else 2)
    line([point(0, 0), point(45, 0), point(45, 0.03)], "#94A3B8")
    entering = psychrolib.GetHumRatioFromRelHum(32, 0.55, 101325)
    leaving = psychrolib.GetHumRatioFromRelHum(14, 0.95, 101325)
    process = [point(32, entering), point(14, leaving), point(24, leaving)]
    line(process, PRIMARY, 3)
    for x, y in process:
        draw.ellipse(((x - 5) * SCALE, (y - 5) * SCALE, (x + 5) * SCALE, (y + 5) * SCALE), fill=PRIMARY, outline="white", width=2 * SCALE)
    label((828, 440), "DRY-BULB TEMPERATURE", 12, "#64748B")
    image.resize((1200, 630), Image.Resampling.LANCZOS).save(PUBLIC / "social-preview.png", optimize=True)


def icons():
    image = Image.new("RGB", (180, 180), "white")
    mark = svg_image("buildvision-mark-color.svg", 116)
    image.paste(mark, ((180 - mark.width) // 2, (180 - mark.height) // 2), mark)
    image.save(PUBLIC / "apple-touch-icon.png", optimize=True)
    small = Image.new("RGBA", (32, 32), "white")
    mark = svg_image("buildvision-mark-color.svg", 26)
    small.paste(mark, ((32 - mark.width) // 2, (32 - mark.height) // 2), mark)
    small.save(PUBLIC / "favicon-32.png", optimize=True)


if __name__ == "__main__":
    social_preview()
    icons()
