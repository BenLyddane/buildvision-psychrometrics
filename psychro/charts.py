"""Pure SVG psychrometric plots with no external resources or random IDs."""
from __future__ import annotations

import html
import math
from pathlib import Path
import re

import psychrolib as psy

from .engine import chart_bounds, temperature_from_si

_logo_source = (Path(__file__).resolve().parent.parent / "data" / "brand" / "buildvision-mark-color.svg").read_text()
_logo_path = re.search(r'<path[^>]* d="([^"]+)"', _logo_source).group(1)


def _nice_step(span: float, target: int = 7) -> float:
    raw = span / target
    magnitude = 10 ** math.floor(math.log10(raw))
    return next(value * magnitude for value in (1, 2, 5, 10) if value * magnitude >= raw)


def _ticks(low: float, high: float, step: float):
    start = math.ceil(low / step) * step
    count = int((high - start) / step) + 1
    return [round(start + i * step, 8) for i in range(max(0, count))]


def render_svg(result: dict) -> str:
    """Render one calculation result. Identical results yield identical bytes."""
    points = result["chart_points_si"]
    units = result["units"]["system"]
    pressure = result["pressure_pa"]
    states = result["states"]
    bounds = chart_bounds(points)
    t_min, t_max = bounds["dry_bulb"]
    w_max = bounds["humidity_ratio"][1]
    width, height = 1280, 880 if len(points) > 8 else 822 if len(points) > 4 else 764
    left, top, plot_w, plot_h = 88, 148, 1074, 430
    right, bottom = left + plot_w, top + plot_h
    x = lambda temperature: left + (temperature - t_min) / (t_max - t_min) * plot_w
    y = lambda humidity: bottom - humidity / w_max * plot_h
    escape = lambda value: html.escape(str(value), quote=True)
    path = lambda items: " ".join(("M" if index == 0 else "L") + f"{xx:.2f},{yy:.2f}" for index, (xx, yy) in enumerate(items))
    t_values = [t_min + i / 240 * (t_max - t_min) for i in range(241)]
    sat_points = [(x(t), y(psy.GetSatHumRatio(t, pressure))) for t in t_values]
    envelope = path([(left, bottom), *sat_points, (right, bottom)]) + " Z"
    palette = ["#3F31DE", "#0891B2", "#9470D8", "#6D5DF0", "#155E75", "#BE6AE0"]
    title_size = 29 if len(result["title"]) < 60 else 22
    title_estimate = sum(0.92 if char in "MW@" else 0.34 if char in " il.,!" else 0.62 for char in result["title"]) * title_size
    title_fit = ' textLength="950" lengthAdjust="spacingAndGlyphs"' if title_estimate > 950 else ''
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="chart-title chart-desc">',
        f'<title id="chart-title">{escape(result["title"])}</title>',
        '<desc id="chart-desc">Psychrometric chart showing dry-bulb temperature, humidity ratio, relative humidity curves, constant enthalpy lines, and numbered air states.</desc>',
        '<defs>',
        f'<clipPath id="plot-clip"><rect x="{left}" y="{top}" width="{plot_w}" height="{plot_h}"/></clipPath>',
        f'<clipPath id="air-envelope"><path d="{envelope}"/></clipPath>',
        '<marker id="flow-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="#3F31DE" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></marker>',
        '</defs>',
        '<rect width="1280" height="100%" rx="20" fill="#FAFAFC"/>',
        '<g font-family="Inter, DejaVu Sans, Arial, sans-serif" fill="#1E1A4D">',
        f'<g transform="translate(49 18) scale(0.14)" aria-label="BuildVision logo"><path d="{_logo_path}" fill="#4A3AFF"/></g>',
        '<text x="90" y="39" font-size="12" font-weight="700" letter-spacing="2.2" fill="#3F31DE">BUILDVISION PSYCHROMETRICS</text>',
        f'<text x="48" y="82" font-size="{title_size}" font-weight="600"{title_fit}>{escape(result["title"])}</text>',
        f'<text x="49" y="111" font-size="13" fill="#817A99">{escape(result["pressure"])} {escape(result["units"]["pressure"])}  ·  {len(points)} air state{"s" if len(points) != 1 else ""}  ·  PsychroLib 2.5.0</text>',
        '<rect x="1049" y="38" width="182" height="32" rx="16" fill="#EFEDFF"/>',
        '<circle cx="1068" cy="54" r="3.5" fill="#3F31DE"/>',
        '<text x="1081" y="58" font-size="11" font-weight="600" fill="#4A3AFF">DETERMINISTIC RESULT</text>',
        f'<rect x="{left}" y="{top}" width="{plot_w}" height="{plot_h}" fill="#fff"/>',
        '<g id="chart-plot" clip-path="url(#plot-clip)">',
        f'<path d="{envelope}" fill="#F8F8FD"/>',
        '<g clip-path="url(#air-envelope)">',
        '<g data-layer="grid">',
    ]
    display_min, display_max = temperature_from_si(t_min, units), temperature_from_si(t_max, units)
    temperature_step = _nice_step(display_max - display_min, 11)
    for value in _ticks(display_min, display_max, temperature_step):
        t = (value - 32) * 5 / 9 if units == "IP" else value
        xx = x(t)
        out.append(f'<path d="M{xx:.2f},{top} V{bottom}" stroke="#E4E5EF" stroke-width="1"/>')
    w_scale = 7000 if units == "IP" else 1000
    humidity_step = _nice_step(w_max * w_scale, 7)
    for value in _ticks(0, w_max * w_scale, humidity_step):
        yy = y(value / w_scale)
        out.append(f'<path d="M{left},{yy:.2f} H{right}" stroke="#E4E5EF" stroke-width="1"/>')
    out.append('</g><g data-layer="enthalpy">')
    # Constant-enthalpy guides are solved through PsychroLib, not approximated
    # by hard-coded chart slopes. They remain clipped to unsaturated air.
    low_h = psy.GetMoistAirEnthalpy(t_min, 0) / 1000
    high_h = psy.GetMoistAirEnthalpy(t_max, w_max) / 1000
    enthalpy_step = _nice_step(high_h - low_h, 12)
    for h in _ticks(low_h, high_h, enthalpy_step):
        valid = []
        for t in t_values:
            w = (h - 1.006 * t) / (2501 + 1.86 * t)
            if w >= 0:
                valid.append((x(t), y(w)))
        if len(valid) > 1:
            display_h = h * 1000 / 2326 if units == "IP" else h
            out.append(f'<path data-parameter="enthalpy" data-value="{display_h:.1f} {escape(result["units"]["enthalpy"])}" d="{path(valid)}" fill="none" stroke="#B8BDDD" stroke-width="0.85" stroke-dasharray="4 5" opacity="0.75"/>')
    out.append('</g><g data-layer="wetbulb">')
    for wet_bulb in _ticks(t_min, t_max, _nice_step(t_max - t_min, 10)):
        curve = []
        for t in t_values:
            if t >= wet_bulb:
                w = psy.GetHumRatioFromTWetBulb(t, wet_bulb, pressure)
                if w > 1e-7:
                    curve.append((x(t), y(w)))
        if len(curve) > 1:
            out.append(f'<path data-parameter="wet_bulb" data-value="{temperature_from_si(wet_bulb, units):.1f} {escape(result["units"]["temperature"])}" d="{path(curve)}" fill="none" stroke="#8BB7C3" stroke-width="0.8" stroke-dasharray="1 6" opacity="0.6"/>')
    out.append('</g></g><g data-layer="rh">')
    for relative_humidity in range(10, 100, 10):
        curve = [(x(t), y(psy.GetHumRatioFromRelHum(t, relative_humidity / 100, pressure))) for t in t_values]
        out.append(f'<path data-parameter="relative_humidity" data-value="{relative_humidity}%" d="{path(curve)}" fill="none" stroke="#B8B6DA" stroke-width="1.1"/>')
    out.append(f'<path data-parameter="saturation" d="{path(sat_points)}" fill="none" stroke="#8076CB" stroke-width="2"/>')
    # RH labels along a vertical fan, moved to the top edge when required.
    for relative_humidity in (20, 40, 60, 80, 100):
        label_t = t_max - (t_max - t_min) * 0.045
        label_w = psy.GetHumRatioFromRelHum(label_t, relative_humidity / 100, pressure)
        if label_w > w_max * 0.92:
            low, high = t_min, label_t
            for _ in range(40):
                mid = (low + high) / 2
                if psy.GetHumRatioFromRelHum(mid, relative_humidity / 100, pressure) > w_max * 0.92:
                    high = mid
                else:
                    low = mid
            label_t = (low + high) / 2
            label_w = psy.GetHumRatioFromRelHum(label_t, relative_humidity / 100, pressure)
        out.append(f'<text x="{x(label_t):.2f}" y="{y(label_w)-6:.2f}" font-size="10" text-anchor="middle" fill="#877FB2" stroke="#FAFAFC" stroke-width="3" paint-order="stroke">{relative_humidity}%</text>')
    out.append('</g><g data-layer="process">')
    for process_path in result.get("chart_paths_si", []):
        line = [(x(point["dry_bulb"]), y(point["humidity_ratio"])) for point in process_path["points"]]
        # Trim the last 15 display pixels along the actual curve, preserving
        # its tangent so the arrow ends outside the destination marker.
        remaining = 15.0
        while len(line) > 1 and remaining > 0:
            ax, ay = line[-2]
            bx, by = line[-1]
            distance = math.hypot(bx - ax, by - ay)
            if distance <= remaining:
                remaining -= distance
                line.pop()
            else:
                line[-1] = (bx - (bx - ax) / distance * remaining, by - (by - ay) / distance * remaining)
                remaining = 0
        if len(line) > 1:
            out.extend([
                f'<path d="{path(line)}" stroke="#fff" stroke-width="7" fill="none"/>',
                f'<path data-parameter="process" d="{path(line)}" stroke="#3F31DE" stroke-width="3" fill="none" marker-end="url(#flow-arrow)"/>',
            ])
    out.append('</g>')
    # Draw state markers last to keep crossing segments behind them.
    for index, point in enumerate(points):
        px, py = x(point["dry_bulb"]), y(point["humidity_ratio"])
        color = palette[index % len(palette)]
        out.extend([
            f'<g data-state-index="{index}" tabindex="0" role="button" aria-label="{escape(point["label"])}: {states[index]["dry_bulb"]:.1f} {escape(result["units"]["temperature"])}, {states[index]["relative_humidity"]:.1f}% relative humidity" style="cursor:pointer">',
            f'<circle cx="{px:.2f}" cy="{py:.2f}" r="16" fill="{color}" opacity="0.10"/>',
            f'<circle cx="{px:.2f}" cy="{py:.2f}" r="11" fill="{color}" stroke="#fff" stroke-width="2.5"/>',
            f'<text x="{px:.2f}" y="{py+4:.2f}" font-size="10" text-anchor="middle" font-weight="700" fill="#fff">{index+1}</text>',
            '</g>',
        ])
    out.append('</g>')
    out.append(f'<path d="M{left},{top} V{bottom} H{right} V{top}" fill="none" stroke="#B8B4D3" stroke-width="1.1"/>')
    for value in _ticks(display_min, display_max, temperature_step):
        t = (value - 32) * 5 / 9 if units == "IP" else value
        xx = x(t)
        out.extend([
            f'<path d="M{xx:.2f},{bottom} v5" stroke="#A49BC7"/>',
            f'<text x="{xx:.2f}" y="{bottom+23}" text-anchor="middle" font-size="11" fill="#8A84A3">{value:g}</text>',
        ])
    for value in _ticks(0, w_max * w_scale, humidity_step):
        yy = y(value / w_scale)
        out.extend([
            f'<path d="M{right},{yy:.2f} h5" stroke="#A49BC7"/>',
            f'<text x="{right+12}" y="{yy+4:.2f}" font-size="11" fill="#8A84A3">{value:g}</text>',
        ])
    out.extend([
        f'<text data-parameter="dry_bulb" x="{left+plot_w/2}" y="{bottom+49}" text-anchor="middle" font-size="12" font-weight="600" fill="#5B547B">Dry-bulb temperature ({escape(result["units"]["temperature"])})</text>',
        f'<text data-parameter="humidity_ratio" x="1239" y="{top+plot_h/2}" transform="rotate(-90 1239 {top+plot_h/2})" text-anchor="middle" font-size="12" font-weight="600" fill="#5B547B">Humidity ratio ({"grains/lb dry air" if units == "IP" else "g/kg dry air"})</text>',
        '<path d="M49,649 H1230" stroke="#E9E7F2"/>',
    ])
    for index, (point, state) in enumerate(zip(points, states)):
        row, column = divmod(index, 4)
        lx, ly = 49 + column * 298, 677 + row * 58
        color = palette[index % len(palette)]
        label = point["label"] if len(point["label"]) <= 29 else point["label"][:27] + "…"
        out.extend([
            f'<circle cx="{lx+9}" cy="{ly-4}" r="9" fill="{color}"/>',
            f'<text x="{lx+9}" y="{ly-1}" text-anchor="middle" font-size="9" font-weight="700" fill="#fff">{index+1}</text>',
            f'<text x="{lx+25}" y="{ly}" font-size="12" font-weight="600">{escape(label)}</text>',
            f'<text x="{lx+25}" y="{ly+21}" font-size="11" fill="#807994">{state["dry_bulb"]:.1f}{escape(result["units"]["temperature"])}  ·  {state["relative_humidity"]:.1f}% RH  ·  {state["enthalpy"]:.1f} {"Btu/lb" if units == "IP" else "kJ/kg"}</text>',
        ])
    has_illustrative_paths = any(item["illustrative"] for item in result.get("chart_paths_si", []))
    path_note = "Coil and specified-state connections are illustrative." if has_illustrative_paths else "Process paths follow the stated physical model."
    out.extend([
        f'<text x="49" y="{height-28}" font-size="10" fill="#928CA4">Solid curves: relative humidity. Dashed guides: constant enthalpy. {path_note}</text>',
        f'<text x="1230" y="{height-28}" font-size="10" fill="#928CA4" text-anchor="end">BuildVision / {escape(units)}</text>',
        '</g></svg>',
    ])
    return "\n".join(out)
