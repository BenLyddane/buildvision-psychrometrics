"""Reproducible engineering psychrometric charts, sampled from PsychroLib.

The abscissa is dry-bulb temperature and the ordinate is humidity ratio. Both
axes are linear. The SVG preserves its aspect ratio rather than stretching
independently along each axis. SI and IP labels share one physical geometry.
"""
from __future__ import annotations

import html
import math
from pathlib import Path
import re

import psychrolib as psy

from .engine import _chart_grid, _chart_paths, chart_bounds, temperature_from_si

_logo_source = (Path(__file__).resolve().parent.parent / "data" / "brand" / "buildvision-mark-color.svg").read_text()
_logo_path = re.search(r'<path[^>]* d="([^"]+)"', _logo_source).group(1)

WIDTH = 1440
LEFT, TOP, PLOT_WIDTH, PLOT_HEIGHT = 100, 176, 1140, 650
VOLUME_IP_FACTOR = 16.01846337396014
COLORS = ["#3F31DE", "#087F9C", "#8B5CC7", "#5F4DE4", "#155E75", "#B755A2"]


def _nice_step(span: float, target: int = 10) -> float:
    raw = max(span / target, 1e-12)
    magnitude = 10 ** math.floor(math.log10(raw))
    return next(value * magnitude for value in (1, 2, 2.5, 5, 10) if value * magnitude >= raw)


def _ticks(low: float, high: float, step: float):
    start = math.ceil((low - step * 1e-9) / step) * step
    return [round(start + i * step, 9) for i in range(max(0, int((high - start) / step + 1e-8) + 1))]


def _escape(value) -> str:
    # JSON permits control characters that XML 1.0 cannot represent. Replace
    # them in visual labels so a public request cannot break SVG/PNG exports.
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "�", str(value))
    return html.escape(text, quote=True)


def _path(points) -> str:
    return " ".join(("M" if i == 0 else "L") + f"{x:.3f},{y:.3f}" for i, (x, y) in enumerate(points))


def _label_number(value: float) -> str:
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def chart_display_data(result: dict) -> dict:
    """Add wheel return/exhaust stations only to the chart's display model.

    Process states and their indexes remain the editable supply-air chain.
    Both static and interactive charts use these same additional coordinates.
    """
    states = [dict(state) for state in result["states"]]
    points = [dict(point) for point in result["chart_points_si"]]
    paths = [dict(path) for path in result.get("chart_paths_si", [])]
    wheels = [(index, segment) for index, segment in enumerate(result.get("segments", [])) if segment.get("wheel")]
    is_ip = result["units"]["system"] == "IP"

    def point_si(state):
        return {"label": state["label"], "dry_bulb": (state["dry_bulb"] - 32) / 1.8 if is_ip else state["dry_bulb"],
                "humidity_ratio": state["humidity_ratio"], "enthalpy": state["enthalpy"] * 2.326 if is_ip else state["enthalpy"]}

    for index, segment in wheels:
        wheel = segment["wheel"]
        suffix = f' · wheel {index + 1}' if len(wheels) > 1 else ''
        for key, station in (("from", "OA"), ("to", "SA")):
            position = segment[key]
            states[position]["label"] += f' ({station})'
            points[position].update(label=states[position]["label"], color="#3F31DE")
        for path in paths:
            if path.get("from") == segment["from"] and path.get("to") == segment["to"]:
                path.update(color="#3F31DE", stream="supply")
        start = len(states)
        for key, label in (("exhaust_inlet", "Return air (RA)"), ("exhaust_outlet", "Exhaust outlet (EA)")):
            state = dict(wheel[key], label=label + suffix)
            states.append(state)
            points.append(dict(point_si(state), color="#0E7490", wheel_step=index, stream="exhaust"))
        exhaust_points = [points[start], points[start + 1]]
        if wheel.get("purge_fraction", 0) > 0 and wheel.get("exhaust_core_outlet"):
            exhaust_points.insert(1, point_si(wheel["exhaust_core_outlet"]))
        samples = _chart_paths(exhaust_points, ["wheel"] * (len(exhaust_points) - 1))
        paths.append({"from": start, "to": start + 1, "kind": "wheel_exhaust", "illustrative": True,
                      "stream": "exhaust", "color": "#0E7490", "dashed": True, "wheel_step": index,
                      "points": [point for path_index, path in enumerate(samples) for point in path["points"][bool(path_index):]]})
    # A purged exhaust path passes through the core outlet before mixing.
    # That intermediate state can lie outside the four reported stations.
    extent_points = points + [point for path in paths for point in path["points"]]
    return {"chart_states": states, "chart_display_points_si": points, "chart_display_paths_si": paths,
            "chart_display_grid_si": _chart_grid(extent_points, result["pressure_pa"]) if wheels else result.get("chart_grid_si")}


def chart_geometry(result: dict) -> dict:
    display = chart_display_data(result)
    bounds = chart_bounds(display["chart_display_points_si"] +
                          [point for path in display["chart_display_paths_si"] for point in path["points"]])
    top = TOP
    return {"temperature_min": bounds["dry_bulb"][0], "temperature_max": bounds["dry_bulb"][1],
            "humidity_ratio_min": 0.0, "humidity_ratio_max": bounds["humidity_ratio"][1],
            "left": LEFT, "top": top, "width": PLOT_WIDTH, "height": PLOT_HEIGHT,
            "pressure_pa": result["pressure_pa"]}


def _bisect(function, target: float, low: float, high: float) -> float:
    for _ in range(60):
        midpoint = (low + high) / 2
        if function(midpoint) > target:
            high = midpoint
        else:
            low = midpoint
    return (low + high) / 2


def render_svg(result: dict) -> str:
    """A pressure-specific chart with labelled RH, h, wet-bulb, v and rho scales."""
    g = chart_geometry(result)
    t_min, t_max, w_max, pressure = g["temperature_min"], g["temperature_max"], g["humidity_ratio_max"], g["pressure_pa"]
    left, top, plot_w, plot_h = g["left"], g["top"], g["width"], g["height"]
    right, bottom = left + plot_w, top + plot_h
    x = lambda t: left + (t - t_min) / (t_max - t_min) * plot_w
    y = lambda w: bottom - w / w_max * plot_h
    display = chart_display_data(result)
    points, states = display["chart_display_points_si"], display["chart_states"]
    paths = display["chart_display_paths_si"]
    units = result["units"]["system"]
    is_ip = units == "IP"
    t_unit = "°F" if is_ip else "°C"
    h_unit = "Btu/lb dry air, SI reference" if is_ip else "kJ/kg dry air"
    v_unit = "ft³/lb dry air" if is_ip else "m³/kg dry air"
    rho_unit = "lb/ft³" if is_ip else "kg/m³"
    w_unit, w_factor = ("grains/lb dry air", 7000) if is_ip else ("g/kg dry air", 1000)
    h_factor = 1000 / 2326 if is_ip else 1
    t_display_min, t_display_max = temperature_from_si(t_min, units), temperature_from_si(t_max, units)
    major_t_step = _nice_step(t_display_max - t_display_min, 12)
    minor_t_step = major_t_step / 5
    major_w_step = _nice_step(w_max * w_factor, 15)
    minor_w_step = major_w_step / 2
    rows = math.ceil(len(points) / 4)
    legend_top = bottom + 106
    height = legend_top + 58 * rows + 63
    samples = [t_min + (t_max - t_min) * i / 500 for i in range(501)]
    saturation = [(t, psy.GetSatHumRatio(t, pressure)) for t in samples]
    envelope = _path([(left, bottom), *((x(t), y(w)) for t, w in saturation), (right, bottom)]) + " Z"
    title_size = 27 if len(result["title"]) < 65 else 21
    show_logo = result.get("chart_options", {}).get("show_logo", True)
    # Keep geometry stable when a client toggles branding without recalculating.
    header_offset = 0
    logo_visibility = '' if show_logo else ' style="display:none"'
    estimate = sum(.94 if c in "MW@" else .32 if c in " il.,!" else .62 for c in result["title"]) * title_size
    fit = ' textLength="1270" lengthAdjust="spacingAndGlyphs"' if estimate > 1270 else ''
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{height}" viewBox="0 0 {WIDTH} {height}" preserveAspectRatio="xMidYMid meet" role="img" aria-labelledby="chart-title chart-desc">',
        f'<title id="chart-title">{_escape(result["title"])}</title>',
        '<desc id="chart-desc">Engineering psychrometric chart. Linear dry-bulb and humidity-ratio axes, pressure-specific saturation boundary, relative humidity, enthalpy, thermodynamic wet-bulb temperature, and dry-air specific volume. Optional moist-air density and dew-point scales.</desc>',
        '<defs>',
        f'<clipPath id="plot-clip"><rect x="{left}" y="{top}" width="{plot_w}" height="{plot_h}"/></clipPath>',
        f'<clipPath id="air-envelope"><path d="{envelope}"/></clipPath>',
        '<marker id="flow-arrow" markerUnits="userSpaceOnUse" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="9" markerHeight="9" orient="auto"><path d="M1 1 L9 5 L1 9" fill="none" stroke="#3F31DE" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker>',
        '<marker id="exhaust-flow-arrow" markerUnits="userSpaceOnUse" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="9" markerHeight="9" orient="auto"><path d="M1 1 L9 5 L1 9" fill="none" stroke="#0E7490" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker>',
        '</defs>',
        f'<rect width="{WIDTH}" height="{height}" fill="#FFFFFF"/>',
        '<g font-family="Inter, DejaVu Sans, Arial, sans-serif" fill="#1E1A4D">',
        f'<g data-chart-logo="true"{logo_visibility}><g transform="translate(46 25) scale(.145)" aria-label="BuildVision logo"><path d="{_logo_path}" fill="#4A3AFF"/></g>',
        '<text x="88" y="46" font-size="14" font-weight="700" letter-spacing="1.2" fill="#3F31DE">BUILDVISION PSYCHROMETRICS</text></g>',
        f'<text x="46" y="{86-header_offset}" font-size="{title_size}" font-weight="600"{fit}>{_escape(result["title"])}</text>',
        f'<text x="47" y="{112-header_offset}" font-size="12" fill="#4D5968">Barometric pressure: {_label_number(result["pressure"])} {_escape(result["units"]["pressure"])}  ·  {units} units  ·  {len(points)} air state{"s" if len(points) != 1 else ""}</text>',
    ]
    process_screen_points = [(x(p["dry_bulb"]), y(p["humidity_ratio"]))
                             for segment in paths for p in segment["points"]]
    state_screen_points = [(x(p["dry_bulb"]), y(p["humidity_ratio"])) for p in points]

    def label_clear(t, w):
        px, py = x(t), y(w) - 5
        return (all(not (abs(px - sx) < 46 and abs(py - sy) < 18) for sx, sy in state_screen_points)
                and all(not (abs(px - sx) < 35 and abs(py - sy) < 11) for sx, sy in process_screen_points))
    # The compact key explains every visible family and its numerical scale.
    keys = [("rh", "#667585", "Relative humidity (%)", ""), ("enthalpy", "#8997A4", f"Enthalpy ({h_unit})", ""),
            ("wetbulb", "#43788B", f"Wet bulb ({t_unit})", "2 3"), ("volume", "#81658F", f"Specific volume ({v_unit})", "6 3")]
    for i, (family, color, label, dash) in enumerate(keys):
        key_x = 47 + i * 342
        dash_attr = f' stroke-dasharray="{dash}"' if dash else ''
        parameter = {"rh": "relative_humidity", "wetbulb": "wet_bulb", "volume": "specific_volume"}.get(family, family)
        out.extend([f'<g data-layer="{family}" data-family-key="{family}" data-parameter="{parameter}"><path d="M{key_x},{142-header_offset} h25" stroke="{color}" stroke-width="1.4"{dash_attr}/>',
                    f'<text x="{key_x+33}" y="{146-header_offset}" font-size="11" fill="#455160">{_escape(label)}</text></g>'])
    attrs = " ".join(f'data-{name.replace("_", "-")}="{value}"' for name, value in g.items())
    out.extend([f'<g id="chart-plot" {attrs}>',
                f'<g clip-path="url(#plot-clip)"><path d="{envelope}" fill="#FBFCFD"/>',
                '<g clip-path="url(#air-envelope)"><g data-layer="grid">'])
    for value in _ticks(t_display_min, t_display_max, minor_t_step):
        temperature = (value - 32) * 5 / 9 if is_ip else value
        major = abs(value / major_t_step - round(value / major_t_step)) < 1e-6
        out.append(f'<path data-family="drybulb" data-value-si="{temperature:.9f}" data-parameter="dry_bulb" data-value="{_label_number(value)} {t_unit}" data-major="{str(major).lower()}" d="M{x(temperature):.3f},{top} V{bottom}" stroke="{"#B8C0C9" if major else "#E1E5E9"}" stroke-width="{.8 if major else .45}"/>')
    for value in _ticks(0, w_max * w_factor, minor_w_step):
        major = abs(value / major_w_step - round(value / major_w_step)) < 1e-6
        out.append(f'<path data-family="humidity" data-value-si="{value / w_factor:.12f}" data-parameter="humidity_ratio" data-value="{_label_number(value)} {_escape(w_unit)}" data-major="{str(major).lower()}" d="M{left},{y(value / w_factor):.3f} H{right}" stroke="{"#B8C0C9" if major else "#E1E5E9"}" stroke-width="{.8 if major else .45}"/>')
    out.append('</g>')
    edge_labels = []

    # Every enthalpy ordinate comes from the actual PsychroLib inversion.
    out.append('<g data-layer="enthalpy">')
    h_low = psy.GetMoistAirEnthalpy(t_min, 0) / 1000
    h_high = psy.GetMoistAirEnthalpy(t_max, w_max) / 1000
    h_step = _nice_step((h_high - h_low) * h_factor, 26)
    h_sat_low = psy.GetSatAirEnthalpy(t_min, pressure) / 1000
    h_sat_high = psy.GetSatAirEnthalpy(t_max, pressure) / 1000
    for display_h in _ticks(h_low * h_factor, h_high * h_factor, h_step):
        h = display_h / h_factor
        curve = []
        for t in samples:
            if h * 1000 >= psy.GetMoistAirEnthalpy(t, 0):
                curve.append((t, psy.GetHumRatioFromEnthalpyAndTDryBulb(h * 1000, t)))
        if len(curve) < 2:
            continue
        out.append(f'<path data-family="enthalpy" data-value-si="{h:.9f}" data-parameter="enthalpy" data-value="{_label_number(display_h)} {_escape(h_unit)}" d="{_path((x(t), y(w)) for t, w in curve)}" fill="none" stroke="#8997A4" stroke-width=".65"/>')
        if h_sat_low <= h <= h_sat_high:
            ts = _bisect(lambda t: psy.GetSatAirEnthalpy(t, pressure) / 1000, h, t_min, t_max)
            ws = psy.GetSatHumRatio(ts, pressure)
            if ws <= w_max and 8 < x(ts) - left:
                edge_labels.append(f'<g data-layer="enthalpy"><path data-scale="enthalpy" data-value-si="{h:.9f}" data-parameter="enthalpy" data-value="{_label_number(display_h)} {_escape(h_unit)}" d="M{x(ts)-5:.3f},{y(ws)-5:.3f} L{x(ts)+2:.3f},{y(ws)+2:.3f}" stroke="#657585" stroke-width=".8"/><text data-scale="enthalpy" data-value-si="{h:.9f}" data-parameter="enthalpy" data-value="{_label_number(display_h)} {_escape(h_unit)}" x="{x(ts)-10:.3f}" y="{y(ws)-8:.3f}" text-anchor="end" font-size="10" fill="#526475">{_label_number(display_h)}</text></g>')
            elif ws > w_max:
                tt = psy.GetTDryBulbFromEnthalpyAndHumRatio(h * 1000, w_max)
                if t_min <= tt <= t_max:
                    edge_labels.append(f'<g data-layer="enthalpy"><text data-scale="enthalpy" data-value-si="{h:.9f}" data-parameter="enthalpy" data-value="{_label_number(display_h)} {_escape(h_unit)}" x="{x(tt):.3f}" y="{top-9}" text-anchor="middle" font-size="10" fill="#526475">{_label_number(display_h)}</text></g>')
    out.append('</g>')

    # Thermodynamic wet-bulb curves are distinct from constant-enthalpy lines.
    out.append('<g data-layer="wetbulb">')
    wb_step = _nice_step(t_display_max - t_display_min, 22)
    for display_wb in _ticks(t_display_min, t_display_max, wb_step):
        wb = (display_wb - 32) * 5 / 9 if is_ip else display_wb
        curve = [(t, psy.GetHumRatioFromTWetBulb(t, wb, pressure)) for t in samples if t >= wb]
        curve = [(t, w) for t, w in curve if w > 1.00001e-7]
        if len(curve) < 2:
            continue
        out.append(f'<path data-family="wetbulb" data-value-si="{wb:.9f}" data-parameter="wet_bulb" data-value="{_label_number(display_wb)} {t_unit}" d="{_path((x(t), y(w)) for t, w in curve)}" fill="none" stroke="#43788B" stroke-width=".75" stroke-dasharray="2 3"/>')
        visible = [(t, w) for t, w in curve if .07 * w_max < w < .93 * w_max and t > wb + (t_max-t_min)*.055]
        if visible:
            t, w = next(((t, w) for t, w in visible if label_clear(t, w)), visible[0])
            out.append(f'<text data-scale="wetbulb" data-value-si="{wb:.9f}" data-parameter="wet_bulb" data-value="{_label_number(display_wb)} {t_unit}" x="{x(t):.3f}" y="{y(w)-5:.3f}" font-size="9.5" fill="#275D71" stroke="#FFF" stroke-width="3" paint-order="stroke">{_label_number(display_wb)}° wb</text>')
    out.append('</g>')

    # Specific volume and density are inverted through PsychroLib's ideal-gas
    # equation; volume is per mass of dry air, density per moist-air volume.
    for family, hidden, color in [("volume", False, "#81658F"), ("density", True, "#9A6034")]:
        display_factor = (VOLUME_IP_FACTOR if family == "volume" else 1 / VOLUME_IP_FACTOR) if is_ip else 1
        if family == "volume":
            low = psy.GetMoistAirVolume(t_min, 0, pressure)
            high = psy.GetMoistAirVolume(t_max, w_max, pressure)
            label_unit, parameter = v_unit, "specific_volume"
        else:
            low = psy.GetMoistAirDensity(t_max, w_max, pressure)
            high = psy.GetMoistAirDensity(t_min, 0, pressure)
            label_unit, parameter = rho_unit, "density"
        step = _nice_step((high - low) * display_factor, 10)
        out.append(f'<g data-layer="{family}"' + (' style="display:none"' if hidden else '') + '>')
        for display_value in _ticks(low * display_factor, high * display_factor, step):
            value = display_value / display_factor
            curve = []
            for i in range(201):
                w = w_max * i / 200
                volume = value if family == "volume" else (1 + w) / value
                t = psy.GetTDryBulbFromMoistAirVolumeAndHumRatio(volume, w, pressure)
                if t_min <= t <= t_max:
                    curve.append((t, w))
            if len(curve) < 2:
                continue
            out.append(f'<path data-family="{family}" data-value-si="{value:.9f}" data-parameter="{parameter}" data-value="{_label_number(display_value)} {_escape(label_unit)}" d="{_path((x(t), y(w)) for t, w in curve)}" fill="none" stroke="{color}" stroke-width=".8" stroke-dasharray="6 3"/>')
            label_points = [(t, w) for t, w in curve if w <= psy.GetSatHumRatio(t, pressure) and w >= w_max * (.12 if family == "volume" else .20)]
            if label_points:
                t, w = label_points[0]
                out.append(f'<text data-scale="{family}" data-value-si="{value:.9f}" data-parameter="{parameter}" data-value="{_label_number(display_value)} {_escape(label_unit)}" x="{x(t)+4:.3f}" y="{y(w)-4:.3f}" font-size="9.5" fill="{color}" stroke="#FFF" stroke-width="3" paint-order="stroke">{_label_number(display_value)}{" v" if family == "volume" else " ρ"}</text>')
        out.append('</g>')
    out.append('</g><g data-layer="rh">')
    for rh in range(10, 101, 10):
        curve = [(t, psy.GetHumRatioFromRelHum(t, rh / 100, pressure)) for t in samples]
        out.append(f'<path data-family="rh" data-value-si="{rh}" data-parameter="{"saturation" if rh == 100 else "relative_humidity"}" data-value="{rh}%" d="{_path((x(t), y(w)) for t, w in curve)}" fill="none" stroke="{"#273849" if rh == 100 else "#667585"}" stroke-width="{1.6 if rh == 100 else .85}"/>')
        label_t = t_max - (t_max - t_min) * .018
        label_w = psy.GetHumRatioFromRelHum(label_t, rh / 100, pressure)
        if label_w > w_max * .965:
            label_t = _bisect(lambda t: psy.GetHumRatioFromRelHum(t, rh / 100, pressure), w_max * .965, t_min, label_t)
            label_w = psy.GetHumRatioFromRelHum(label_t, rh / 100, pressure)
        # Saturation labels sit inside the physical envelope; the enthalpy
        # scale occupies the other side of that same boundary.
        label_x = x(label_t) + (8 if rh == 100 else -4)
        label_y = y(label_w) + (10 if rh == 100 else -5)
        anchor = "start" if rh == 100 else "end"
        out.append(f'<text data-scale="rh" data-value-si="{rh}" data-parameter="{"saturation" if rh == 100 else "relative_humidity"}" data-value="{rh}%" x="{label_x:.3f}" y="{label_y:.3f}" font-size="10" text-anchor="{anchor}" font-weight="500" fill="#344555" stroke="#FFF" stroke-width="3" paint-order="stroke">{rh}%</text>')
    out.append('</g></g>')  # RH, rectangular plot clipping
    out.extend(edge_labels)
    out.extend(['<g data-layer="density" data-family-key="density" data-parameter="density" style="display:none">',
                f'<path d="M{left+20},{top+28} h25" stroke="#9A6034" stroke-width="1.1" stroke-dasharray="6 3"/>',
                f'<text x="{left+53}" y="{top+32}" font-size="11" fill="#865029">Moist-air density ({rho_unit})</text>', '</g>'])
    out.append('<g data-layer="process" clip-path="url(#plot-clip)">')
    for process_path in paths:
        line = [(x(p["dry_bulb"]), y(p["humidity_ratio"])) for p in process_path["points"]]
        remaining = 12.0
        while len(line) > 1 and remaining > 0:
            ax, ay = line[-2]
            bx, by = line[-1]
            distance = math.hypot(bx - ax, by - ay)
            if distance <= remaining:
                remaining -= distance
                line.pop()
            else:
                line[-1] = (bx - (bx - ax) * remaining / distance, by - (by - ay) * remaining / distance)
                remaining = 0
        if len(line) > 1:
            connection = f'{points[process_path["from"]]["label"]} → {points[process_path["to"]]["label"]}'
            color = process_path.get("color", "#3F31DE")
            dash = ' stroke-dasharray="7 4"' if process_path.get("dashed") else ''
            marker = "exhaust-flow-arrow" if process_path.get("stream") == "exhaust" else "flow-arrow"
            out.extend([f'<path d="{_path(line)}" stroke="#FFF" stroke-width="4.6" fill="none"/>',
                        f'<path data-parameter="process" data-value="{_escape(connection)}" data-process-kind="{_escape(process_path["kind"])}" data-illustrative="{str(process_path["illustrative"]).lower()}" d="{_path(line)}" stroke="{color}" stroke-width="2.1"{dash} fill="none" marker-end="url(#{marker})"/>'])
    out.append('</g>')
    for i, point in enumerate(points):
        px, py = x(point["dry_bulb"]), y(point["humidity_ratio"])
        color = point.get("color", COLORS[i % len(COLORS)])
        out.extend([
            f'<g data-state-index="{i}" data-temperature-si="{point["dry_bulb"]}" data-humidity-ratio-si="{point["humidity_ratio"]}" tabindex="0" role="button" aria-label="{_escape(point["label"])}: {states[i]["dry_bulb"]:.1f} {t_unit}, {states[i]["relative_humidity"]:.1f}% relative humidity" style="cursor:pointer">',
            f'<circle cx="{px:.3f}" cy="{py:.3f}" r="13" fill="{color}" opacity=".10"/>',
            f'<circle data-state-marker="true" cx="{px:.3f}" cy="{py:.3f}" r="9" fill="{color}" stroke="#FFF" stroke-width="2"/>',
            f'<text x="{px:.3f}" y="{py+3.5:.3f}" font-size="9" text-anchor="middle" font-weight="700" fill="#FFF">{i+1}</text>', '</g>'])
    out.append('</g>')  # chart-plot
    out.extend([
        f'<path data-axis="drybulb" data-parameter="dry_bulb" d="M{left},{bottom} H{right}" fill="none" stroke="#455565" stroke-width="1.2"/>',
        f'<path data-axis="humidity" data-parameter="humidity_ratio" d="M{right},{bottom} V{top}" fill="none" stroke="#455565" stroke-width="1.2"/>'])
    for value in _ticks(t_display_min, t_display_max, major_t_step):
        t = (value - 32) * 5 / 9 if is_ip else value
        attrs = f'data-scale="drybulb" data-value-si="{t:.9f}" data-parameter="dry_bulb" data-value="{_label_number(value)} {t_unit}"'
        out.extend([f'<path {attrs} d="M{x(t):.3f},{bottom} v6" stroke="#455565"/>',
                    f'<text {attrs} x="{x(t):.3f}" y="{bottom+25}" text-anchor="middle" font-size="12" fill="#334456">{_label_number(value)}</text>'])
    for value in _ticks(0, w_max * w_factor, major_w_step):
        attrs = f'data-scale="humidity" data-value-si="{value / w_factor:.12f}" data-parameter="humidity_ratio" data-value="{_label_number(value)} {_escape(w_unit)}"'
        out.extend([f'<path {attrs} d="M{right},{y(value / w_factor):.3f} h6" stroke="#455565"/>',
                    f'<text {attrs} x="{right+13}" y="{y(value / w_factor)+4:.3f}" font-size="12" fill="#334456">{_label_number(value)}</text>'])
    out.extend([
        f'<text data-axis="drybulb" data-parameter="dry_bulb" x="{left+plot_w/2}" y="{bottom+52}" text-anchor="middle" font-size="14" font-weight="600" fill="#24384A">Dry-bulb temperature ({t_unit})</text>',
        f'<text data-axis="humidity" data-parameter="humidity_ratio" x="{right+66}" y="{top+plot_h/2}" transform="rotate(-90 {right+66} {top+plot_h/2})" text-anchor="middle" font-size="13" font-weight="600" fill="#24384A">Humidity ratio ({w_unit})</text>',
        '<g data-layer="dewpoint" style="display:none">',
        f'<path data-axis="dewpoint" data-parameter="dew_point" d="M{right+109},{top} V{bottom}" stroke="#2E7A80" stroke-width=".9"/>'])
    dp_low = max(-80, psy.GetTDewPointFromHumRatio(t_max, 1e-7, pressure))
    dp_high = min(t_max, psy.GetTDewPointFromHumRatio(t_max, w_max, pressure))
    dp_step = _nice_step(temperature_from_si(dp_high, units) - temperature_from_si(dp_low, units), 18)
    for display_dp in _ticks(temperature_from_si(dp_low, units), temperature_from_si(dp_high, units), dp_step):
        dp = (display_dp - 32) * 5 / 9 if is_ip else display_dp
        w = psy.GetHumRatioFromTDewPoint(dp, pressure)
        if w >= w_max * .02:
            attrs = f'data-scale="dewpoint" data-value-si="{dp:.9f}" data-humidity-ratio-si="{w:.12f}" data-parameter="dew_point" data-value="{_label_number(display_dp)} {t_unit}"'
            out.extend([f'<path {attrs} d="M{right+109},{y(w):.3f} h5" stroke="#2E7A80"/>',
                        f'<text {attrs} x="{right+120}" y="{y(w)+3:.3f}" font-size="10" fill="#2E7A80">{_label_number(display_dp)}</text>'])
    out.extend([f'<text data-axis="dewpoint" data-parameter="dew_point" x="{right+170}" y="{top+plot_h/2}" transform="rotate(-90 {right+170} {top+plot_h/2})" text-anchor="middle" font-size="12" fill="#2E7A80">Dew-point temperature ({t_unit})</text>', '</g>'])
    # Keep the state legend outside the plotting rectangle, even for 12 states.
    out.append(f'<path d="M47,{legend_top-21} H1393" stroke="#DDE2E8"/>')
    for i, (point, state) in enumerate(zip(points, states)):
        row, column = divmod(i, 4)
        lx, ly = 47 + column * 340, legend_top + row * 58
        label = point["label"] if len(point["label"]) <= 33 else point["label"][:31] + "…"
        label_estimate = sum(.94 if c in "MW@" else .32 if c in " il.,!" else .62 for c in label) * 11.5
        label_fit = ' textLength="290" lengthAdjust="spacingAndGlyphs"' if label_estimate > 290 else ''
        out.extend([
            f'<circle cx="{lx+8}" cy="{ly-4}" r="8" fill="{point.get("color", COLORS[i % len(COLORS)])}"/>',
            f'<text x="{lx+8}" y="{ly-1}" text-anchor="middle" font-size="8" font-weight="700" fill="#FFF">{i+1}</text>',
            f'<text x="{lx+24}" y="{ly}" font-size="11.5" font-weight="600"{label_fit}>{_escape(label)}</text>',
            f'<text x="{lx+24}" y="{ly+20}" font-size="10.5" fill="#536172">{state["dry_bulb"]:.1f}{t_unit}  ·  {state["relative_humidity"]:.1f}% RH  ·  {state["enthalpy"]:.1f} {"Btu/lb" if is_ip else "kJ/kg"}</text>'])
    note = "Wheel / coil / specified-state paths: illustrative · " if any(p["illustrative"] for p in paths) else ""
    out.extend([
        f'<text x="47" y="{height-37}" font-size="10" fill="#5C6878">{note}Enthalpy reference: PsychroLib SI · Specific volume: dry-air basis · Density: moist-air basis</text>',
        f'<text x="47" y="{height-19}" font-size="9.5" fill="#778291">PsychroLib 2.5.0 · ASHRAE Fundamentals (2017), Chapter 1</text>',
        f'<g data-chart-logo="true"{logo_visibility}><text x="1393" y="{height-19}" font-size="10" fill="#3F31DE" text-anchor="end">BuildVision</text></g>',
        '</g></svg>'])
    selected = set(result.get("chart_options", {}).get("layers", ["grid", "rh", "enthalpy", "wetbulb", "volume"]))

    def apply_layer_visibility(match):
        attributes, family = match.group(1), match.group(2)
        attributes = re.sub(r'\s+style="display:none"', '', attributes)
        if family not in selected and family != "process":
            attributes += ' style="display:none"'
        return '<g' + attributes + '>'

    return re.sub(r'<g(\s+[^>]*\bdata-layer="([^"]+)"[^>]*)>', apply_layer_visibility, "\n".join(out))
