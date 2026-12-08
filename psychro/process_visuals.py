"""Equipment-shaped process diagrams shared by the website, exports and MCP.

The engine is the sole source of air states and transfer rates. Diagrams only
format solved values and show the balance equations used by that engine.
"""
from __future__ import annotations

import math
import re
import textwrap
from copy import deepcopy
from xml.sax.saxutils import escape

from .engine import BTU_PER_LB_TO_J_PER_KG, CFM_PER_M3_S, LB_PER_KG, unit_labels

WIDTH = 1120
INDIGO = "#3F31DE"
TEAL = "#0E7490"
INK = "#1E1A4D"
MUTED = "#64748B"
BORDER = "#E2E8F0"
PURGE = "#B45309"


def _clean(value):
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "�", str(value)).replace("\u2014", ": ")


def _num(value, places=2):
    if value is None:
        return "Flow required"
    if value == 0:
        return "0"
    # Retain real small flows, rates and effectiveness ratios. Rounding an
    # allowed ratio to zero would put a false zero divisor in the equations.
    # Scientific notation also keeps maximum supported flow/load values from
    # overflowing the fixed geometry in reports and presentation slides.
    if abs(value) < 10 ** -places or abs(value) >= 10_000_000:
        return f"{value:.3e}"
    return f"{value:,.{places}f}".rstrip("0").rstrip(".") if places else f"{value:,.0f}"


def _text(x, y, value, size=16, color=INK, weight=400, **attrs):
    extra = " ".join(f'{key.replace("_", "-")}="{escape(str(value))}"' for key, value in attrs.items())
    # Inter has no Greek subscript beta glyph. Use a real Latin subscript b
    # for stream B instead of relying on the renderer's host font fallback.
    content = escape(_clean(value)).replace("ᵦ", '<tspan baseline-shift="sub" font-size="75%">b</tspan>')
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{color}" font-weight="{weight}" {extra}>{content}</text>'


def _rect(x, y, width, height, fill="white", stroke=BORDER, radius=8):
    return f'<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="{radius}" fill="{fill}" stroke="{stroke}"/>'


def _line(x1, y1, x2, y2, color=BORDER, width=1, **attrs):
    extra = " ".join(f'{key.replace("_", "-")}="{value}"' for key, value in attrs.items())
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{width}" {extra}/>'


def _arrow(x1, y, x2, color=INDIGO, width=4):
    sign = 1 if x2 > x1 else -1
    return (_line(x1, y, x2 - sign * 10, y, color, width, stroke_linecap="round")
            + f'<path d="M{x2},{y} l{-sign * 12},-7 v14 z" fill="{color}"/>')


def _humidity(units):
    return (7000, "grains/lb") if units["system"] == "IP" else (1000, "g/kg")


def _stream(identifier, label, role, state, mass, volume_flow=None):
    stream = {"id": identifier, "label": label, "role": role, "state": dict(state), "mass_flow": mass}
    if volume_flow is not None:
        stream["volume_flow"] = volume_flow
    return stream


def _stream_card(stream, x, y, units, color=INDIGO):
    state = stream["state"]
    scale, moisture_unit = _humidity(units)
    mass = stream["mass_flow"]
    label = stream["label"]
    mass_text = "Airflow not supplied" if mass is None else f'{_num(mass)} {units["mass_flow"]}'
    volume = stream.get("volume_flow")
    height = 154 if volume is not None else 142
    flow_text = (_text(x + 18, y + 126, f'{_num(volume)} {"CFM" if units["system"] == "IP" else "m³/s"} actual', 12, color)
                 + _text(x + 18, y + 146, mass_text, 11, MUTED)) if volume is not None else _text(x + 18, y + 128, mass_text, 12, MUTED)
    return (f'<g class="process-stream" data-stream="{escape(stream["id"])}"><title>{escape(_clean(state.get("label", label)))}</title>'
            + _rect(x, y, 248, height)
            + _rect(x, y, 4, height, color, color, 2)
            + _text(x + 18, y + 25, label.upper(), 12, color, 600, letter_spacing=".7")
            + _text(x + 18, y + 60, f'{_num(state["dry_bulb"])} {units["temperature"]}', 27, INK, 600)
            + _text(x + 230, y + 60, f'{_num(state["relative_humidity"])}% RH', 14, MUTED, text_anchor="end")
            + _text(x + 18, y + 83, f'W  {_num(state["humidity_ratio"] * scale)} {moisture_unit}', 14)
            + _text(x + 18, y + 105, f'h   {_num(state["enthalpy"])} {units["enthalpy"]}', 14)
            + flow_text + '</g>')


def _metric(key, label, value, unit):
    return {"key": key, "label": label, "value": value, "unit": unit}


def _equation(label, formula, substitution):
    return {"label": label, "formula": formula, "substitution": substitution}


def _heat_equation(result, a, b, segment, label="Air-side heat transfer"):
    mass = segment.get("dry_air_mass_flow", result.get("dry_air_mass_flow"))
    factor = 60 if result["units"]["system"] == "IP" else 1
    suffix = " × 60" if factor == 60 else ""
    formula = f'Q = m × (h₂ − h₁){suffix}'
    if mass is None:
        substitution = f'Δh = {_num(b["enthalpy"])} − {_num(a["enthalpy"])} = {_num(segment["delta_enthalpy"])} {result["units"]["enthalpy"]}; supply airflow for Q.'
    else:
        substitution = f'{_num(mass)} × ({_num(b["enthalpy"])} − {_num(a["enthalpy"])}){suffix} = {_num(segment["total_load"])} {result["units"]["load"]}'
    return _equation(label, formula, substitution)


def _moisture_equation(result, a, b, segment, kind):
    units = result["units"]
    scale, moisture_unit = _humidity(units)
    mass = segment.get("dry_air_mass_flow", result.get("dry_air_mass_flow"))
    seconds = 60 if units["system"] == "IP" else 3600
    sign = -1 if kind == "cooling_coil" else 1
    label = "Condensate removed" if sign == -1 else "Moisture added"
    order = "W₁ − W₂" if sign == -1 else "W₂ − W₁"
    difference = (b["humidity_ratio"] - a["humidity_ratio"]) * sign
    rate = segment["condensate_rate"] if sign == -1 else segment["water_added_rate"]
    formula = f'mᵥ = m × ({order}) × {seconds}'
    if mass is None:
        substitution = f'ΔW = {_num(difference * scale)} {moisture_unit}; supply airflow for the moisture rate.'
    else:
        substitution = f'{_num(mass)} × {_num(difference * scale)} / {scale} × {seconds} = {_num(rate)} {units["water_rate"]}'
    return _equation(label, formula, substitution)


def _wheel_data(result, segment, index):
    wheel = segment["wheel"]
    a, b = (result["states"][segment[key]] for key in ("from", "to"))
    e, f = wheel["exhaust_inlet"], wheel["exhaust_outlet"]
    core = wheel.get("exhaust_core_outlet", f)
    purge_fraction = wheel.get("purge_fraction", 0)
    has_purge = purge_fraction > 0
    units = result["units"]
    scale, moisture_unit = _humidity(units)
    ratio = wheel["exhaust_flow_ratio"]
    cp_supply = 1.006 + 1.86 * a["humidity_ratio"]
    cp_exhaust = 1.006 + 1.86 * e["humidity_ratio"]
    capacity_ratio = min(cp_supply, ratio * cp_exhaust) / cp_supply
    sensible, latent = wheel["sensible_effectiveness"], wheel["latent_effectiveness"]
    equations = [
        _equation("Supply leaving temperature", "Tₛ,out = Tₛ,in + εₛ × (Cmin / Cₛ) × (Tₑ,in − Tₛ,in)",
                  f'{_num(a["dry_bulb"])} + {_num(sensible)} × {_num(capacity_ratio, 4)} × ({_num(e["dry_bulb"])} − {_num(a["dry_bulb"])}) = {_num(b["dry_bulb"])} {units["temperature"]}'),
        _equation("Supply leaving moisture", "Wₛ,out = Wₛ,in + εₗ × min(1, r) × (Wₑ,in − Wₛ,in)",
                  f'{_num(a["humidity_ratio"] * scale)} + {_num(latent)} × {_num(min(1, ratio))} × ({_num(e["humidity_ratio"] * scale)} − {_num(a["humidity_ratio"] * scale)}) = {_num(b["humidity_ratio"] * scale)} {moisture_unit}'),
        _equation("Core exhaust enthalpy" if has_purge else "Exhaust enthalpy balance",
                  f'hₑ,{"core" if has_purge else "out"} = hₑ,in − (hₛ,out − hₛ,in) / r',
                  f'{_num(e["enthalpy"])} − ({_num(b["enthalpy"])} − {_num(a["enthalpy"])}) / {_num(ratio, 4)} = {_num(core["enthalpy"])} {units["enthalpy"]}'),
        _equation("Core exhaust moisture" if has_purge else "Exhaust moisture balance",
                  f'Wₑ,{"core" if has_purge else "out"} = Wₑ,in − (Wₛ,out − Wₛ,in) / r',
                  f'{_num(e["humidity_ratio"] * scale)} − ({_num(b["humidity_ratio"] * scale)} − {_num(a["humidity_ratio"] * scale)}) / {_num(ratio, 4)} = {_num(core["humidity_ratio"] * scale)} {moisture_unit}'),
    ]
    supply_mass = wheel["supply_dry_air_mass_flow"]
    exhaust_mass = wheel["exhaust_dry_air_mass_flow"]
    supply_outlet_mass = wheel.get("supply_outlet_dry_air_mass_flow", supply_mass)
    exhaust_outlet_mass = wheel.get("exhaust_outlet_dry_air_mass_flow", exhaust_mass)
    volume_unit = "CFM" if units["system"] == "IP" else "m³/s"
    metrics = [_metric("sensible_effectiveness", "Sensible efficiency εₛ", sensible * 100, "%"),
               _metric("latent_effectiveness", "Latent efficiency εₗ", latent * 100, "%"),
               _metric("total_load", "Gross core recovery" if has_purge else "Supply heat transfer", wheel["total_load"], units["load"]),
               _metric("delivered_total_load", "Delivered recovery", wheel["delivered_total_load"], units["load"]) if has_purge else
               _metric("moisture_transfer_rate", "Supply vapor transfer", wheel["moisture_transfer_rate"], units["water_rate"])]
    if has_purge:
        equations.extend([
            _equation("Exhaust enthalpy after purge mixing", "hₑ,out = (r × hₑ,core + p × hₛ,out) / (r + p)",
                      f'({_num(ratio, 4)} × {_num(core["enthalpy"])} + {_num(purge_fraction, 4)} × {_num(b["enthalpy"])}) / {_num(ratio + purge_fraction, 4)} = {_num(f["enthalpy"])} {units["enthalpy"]}'),
            _equation("Exhaust moisture after purge mixing", "Wₑ,out = (r × Wₑ,core + p × Wₛ,out) / (r + p)",
                      f'({_num(ratio, 4)} × {_num(core["humidity_ratio"] * scale)} + {_num(purge_fraction, 4)} × {_num(b["humidity_ratio"] * scale)}) / {_num(ratio + purge_fraction, 4)} = {_num(f["humidity_ratio"] * scale)} {moisture_unit}'),
            _equation("Purge diverted at the supply outlet", "mₚ = p × mₛ; Vₚ = mₚ × vₛ,out",
                      f'{_num(purge_fraction, 4)} × {_num(supply_mass)} = {_num(wheel["purge_dry_air_mass_flow"])} {units["mass_flow"]}; Vₚ = {_num(wheel["purge_volume_flow"])} {volume_unit}'),
            _equation("Recovery delivered with the remaining supply", "Qdelivered = (1 − p) × Qcore",
                      f'(1 − {_num(purge_fraction, 4)}) × {_num(wheel["total_load"])} = {_num(wheel["delivered_total_load"])} {units["load"]}'),
        ])

    def stream(identifier, label, role, state, mass):
        return _stream(identifier, label, role, state, mass, mass * state["specific_volume"] if mass is not None else None)

    return {"id": f"process-{index + 1}", "kind": "wheel", "title": "Enthalpy recovery wheel" if wheel["wheel_type"] == "enthalpy" else "Dry sensible wheel",
            "subtitle": f'Two airstreams · r = exhaust / supply dry-air mass = {_num(ratio, 4)}',
            "wheel_type": wheel["wheel_type"], "width": WIDTH, "height": 1068 if has_purge else 774,
            "streams": [stream("supply_inlet", "Supply inlet", "inlet", a, supply_mass),
                        stream("supply_outlet", "Supply outlet", "outlet", b, supply_outlet_mass),
                        stream("exhaust_inlet", "Exhaust inlet", "inlet", e, exhaust_mass),
                        stream("exhaust_outlet", "Exhaust outlet", "outlet", f, exhaust_outlet_mass)],
            "purge": {"fraction": purge_fraction, "mass_flow": wheel.get("purge_dry_air_mass_flow", 0),
                      "volume_flow": wheel.get("purge_volume_flow", 0), "volume_unit": volume_unit},
            "metrics": metrics,
            "equations": equations,
            "note": ("Manual purge diverts recovered supply air into core exhaust after exchange. Delivered recovery excludes purge. Additional purge-sector exchange and leakage are not modeled. C = dry-air mass flow × moist-air heat capacity; positive recovery adds energy to supply."
                     if has_purge else "C = dry-air mass flow × moist-air heat capacity. Positive transfer adds to supply; exhaust transfer is equal and opposite. Vapor transfer is not condensate."),
            "units": units}


def _mixing_data(result):
    a, b, c = result["states"]
    mix = result["mixing"]
    fraction, other = mix["fraction_a"], mix["fraction_b"]
    mass = result.get("dry_air_mass_flow")
    units = result["units"]
    scale, moisture_unit = _humidity(units)
    return {"id": "process-1", "kind": "mixing", "title": "Adiabatic air mixing", "subtitle": "Two inlet streams combine into one mixed airstream",
            "width": WIDTH, "height": 674,
            "streams": [_stream("stream_a", "Stream A inlet", "inlet", a, mass * fraction if mass is not None else None),
                        _stream("stream_b", "Stream B inlet", "inlet", b, mass * other if mass is not None else None),
                        _stream("mixed", "Mixed air outlet", "outlet", c, mass)],
            "metrics": [_metric("fraction_a", "Stream A dry-air share", fraction * 100, "%"),
                        _metric("fraction_b", "Stream B dry-air share", other * 100, "%"),
                        _metric("dry_air_mass_flow", "Mixed dry-air flow", mass, units["mass_flow"])],
            "equations": [
                _equation("Conserved enthalpy", "hₘ = fₐ × hₐ + (1 − fₐ) × hᵦ", f'{_num(fraction, 4)} × {_num(a["enthalpy"])} + {_num(other, 4)} × {_num(b["enthalpy"])} = {_num(c["enthalpy"])} {units["enthalpy"]}'),
                _equation("Conserved water vapor", "Wₘ = fₐ × Wₐ + (1 − fₐ) × Wᵦ", f'{_num(fraction, 4)} × {_num(a["humidity_ratio"] * scale)} + {_num(other, 4)} × {_num(b["humidity_ratio"] * scale)} = {_num(c["humidity_ratio"] * scale)} {moisture_unit}'),
            ], "note": "Mixing fractions use dry-air mass, not volume. Dry air, water vapor and enthalpy are conserved; no sequential heating or cooling load is assigned.", "units": units}


def _ordinary_data(result, segment, index, step):
    a, b = (result["states"][segment[key]] for key in ("from", "to"))
    kind = step.get("kind", "connection")
    units = result["units"]
    scale, moisture_unit = _humidity(units)
    mass = segment.get("dry_air_mass_flow", result.get("dry_air_mass_flow"))
    heating = b["dry_bulb"] >= a["dry_bulb"]
    titles = {"sensible": "Sensible heating" if heating else "Sensible cooling", "cooling_coil": "Cooling and dehumidification", "evaporative": "Direct evaporative cooling", "humidification": "Isothermal humidification", "connection": "Air-state process balance"}
    subtitles = {"sensible": "Temperature changes at constant humidity ratio", "cooling_coil": "Air cools across a coil; removed moisture drains as condensate", "evaporative": "Water evaporates into air at constant moist-air enthalpy", "humidification": "Moisture is added; external heat holds dry-bulb temperature", "connection": "Energy and moisture difference between the specified air states"}
    equations = [_heat_equation(result, a, b, segment)]
    metrics = [_metric("total_load", "Air-side heat transfer", segment["total_load"], units["load"]),
               _metric("dry_bulb_change", "Temperature change", b["dry_bulb"] - a["dry_bulb"], f'Δ{units["temperature"]}'),
               _metric("delta_humidity_ratio", "Humidity-ratio change", segment["delta_humidity_ratio"] * scale, moisture_unit)]
    note = "Positive heat adds energy to the air. Rates require dry-air mass flow. Enthalpy uses the same SI reference in both unit systems."
    if kind == "sensible":
        equations.append(_equation("Moisture stays constant", "W₂ = W₁", f'{_num(b["humidity_ratio"] * scale)} = {_num(a["humidity_ratio"] * scale)} {moisture_unit}'))
    elif kind in ("cooling_coil", "humidification"):
        equations.append(_moisture_equation(result, a, b, segment, kind))
        if kind == "cooling_coil":
            metrics[2] = _metric("condensate_rate", "Condensate removed", segment["condensate_rate"], units["water_rate"])
            note = "Specified leaving conditions, without a coil bypass-factor model. Air-side heat excludes condensate liquid enthalpy."
        else:
            metrics[1] = _metric("water_added_rate", "Water added", segment["water_added_rate"], units["water_rate"])
            note = "Isothermal water-vapor addition with external heat to hold temperature. This is not a steam-injection performance model."
    elif kind == "evaporative":
        efficiency = step["efficiency"]
        metrics[1] = _metric("efficiency", "Evaporative efficiency ε", efficiency * 100, "%")
        equations = [_equation("Constant moist-air enthalpy", "h₂ = h₁", f'{_num(b["enthalpy"])} = {_num(a["enthalpy"])} {units["enthalpy"]}')]
        if efficiency > 0:
            saturation = a["dry_bulb"] - (a["dry_bulb"] - b["dry_bulb"]) / efficiency
            substitution = f'{_num(a["dry_bulb"])} − {_num(efficiency)} × ({_num(a["dry_bulb"])} − {_num(saturation)}) = {_num(b["dry_bulb"])} {units["temperature"]}'
        else:
            substitution = f'ε = 0: T₂ = T₁ = {_num(b["dry_bulb"])} {units["temperature"]}'
        equations.append(_equation("Approach to adiabatic saturation", "T₂ = T₁ − ε × (T₁ − Tₐₛ)", substitution))
        note = "Tₐₛ is the saturation temperature at the inlet enthalpy and pressure. Liquid-water sensible enthalpy is neglected."
    else:
        equations.append(_equation("Water-vapor difference", "ΔW = W₂ − W₁", f'{_num(b["humidity_ratio"] * scale)} − {_num(a["humidity_ratio"] * scale)} = {_num(segment["delta_humidity_ratio"] * scale)} {moisture_unit}'))
        note = "User-specified state connection. The diagram shows an energy and moisture balance, without assuming a particular piece of equipment."
    return {"id": f"process-{index + 1}", "kind": kind, "title": titles[kind], "subtitle": subtitles[kind],
            "width": WIDTH, "height": 600, "heating": heating,
            "streams": [_stream("inlet", "Entering air", "inlet", a, mass), _stream("outlet", "Leaving air", "outlet", b, mass)],
            "metrics": metrics, "equations": equations, "note": note, "units": units}


def _wheel_equipment(identifier):
    cx, cy, radius = 560, 267, 118
    parts = [f'<g class="process-wheel">', f'<circle cx="{cx}" cy="{cy}" r="{radius + 8}" fill="#F8FAFC" stroke="{BORDER}" stroke-width="2"/>',
             f'<circle cx="{cx}" cy="{cy}" r="{radius}" fill="#F5F4FF" stroke="{INDIGO}" stroke-width="2"/>',
             f'<defs><clipPath id="{identifier}-rotor"><circle cx="{cx}" cy="{cy}" r="{radius - 5}"/></clipPath></defs>',
             f'<g clip-path="url(#{identifier}-rotor)">', _rect(cx - radius, cy - radius, radius * 2, radius, "#E9E7FF", "none", 0),
             _rect(cx - radius, cy, radius * 2, radius, "#DFF3F5", "none", 0), '<g class="process-wheel-rotor">']
    for degrees in range(0, 360, 15):
        angle = math.radians(degrees)
        x, y = cx + radius * math.cos(angle), cy + radius * math.sin(angle)
        parts.append(_line(cx, cy, round(x, 2), round(y, 2), "#C3C4E4", 1))
    parts.extend(['</g>', _arrow(444, 184, 678, INDIGO, 6), _arrow(676, 360, 442, TEAL, 6), '</g>',
                  _line(434, cy, 686, cy, "white", 6),
                  f'<circle cx="{cx}" cy="{cy}" r="31" fill="white" stroke="{INDIGO}" stroke-width="2"/>',
                  f'<circle cx="{cx}" cy="{cy}" r="8" fill="{INDIGO}"/>',
                  '<path d="M542 259 A20 20 0 0 1 574 252" fill="none" stroke="#3F31DE" stroke-width="2"/>',
                  '<path d="M575 246 L576 256 L566 255" fill="none" stroke="#3F31DE" stroke-width="2"/>',
                  '</g>'])
    return ''.join(parts)


def _purge_branch(diagram):
    purge = diagram["purge"]
    path = "M776 184 V348 C792 348 792 372 776 372 V450 H322 V370"
    label = f'Purge to exhaust: {_num(purge["volume_flow"])} {purge["volume_unit"]} ({_num(purge["fraction"] * 100)}%)'
    return (f'<g class="process-purge"><title>{escape(label)} at the supply outlet</title>'
            + f'<path d="{path}" fill="none" stroke="white" stroke-width="9"/>'
            + f'<path d="{path}" fill="none" stroke="{PURGE}" stroke-width="3" stroke-linejoin="round"/>'
            + f'<circle cx="776" cy="184" r="5" fill="{PURGE}"/>'
            + f'<path d="M322 360 l-6 12 h12 z" fill="{PURGE}"/>'
            + _text(560, 476, label, 14, PURGE, 600, text_anchor="middle")
            + _text(560, 496, f'{_num(purge["mass_flow"])} {diagram["units"]["mass_flow"]} diverted from supply', 12, MUTED, text_anchor="middle")
            + '</g>')


def _ordinary_equipment(diagram):
    kind = diagram["kind"]
    color = "#B45309" if kind == "sensible" and diagram["heating"] else INDIGO if kind in ("humidification", "connection") else TEAL
    parts = [_rect(420, 150, 280, 186, "#F8FAFC", BORDER, 8),
             _line(421, 181, 699, 181, BORDER), _line(421, 304, 699, 304, BORDER),
             _arrow(276, 244, 418, INDIGO), _arrow(702, 244, 844, INDIGO)]
    if kind in ("sensible", "cooling_coil"):
        parts.extend([_rect(484, 166, 152, 155, "#FFF7ED" if color == "#B45309" else "#E5F2F7", "none", 3)])
        for x in range(492, 635, 12):
            parts.append(_line(x, 173, x, 313, "#F5D4A6" if color == "#B45309" else "#C0D9E4", 2))
        parts.append(f'<path d="M500 174 H607 Q620 174 620 187 V200 Q620 212 607 212 H513 Q500 212 500 225 V239 Q500 251 513 251 H607 Q620 251 620 264 V277 Q620 290 607 290 H500" stroke="{color}" stroke-width="6" fill="none" stroke-linecap="round"/>')
        if kind == "cooling_coil":
            parts.extend(['<path d="M485 338 H634 L619 352 H500 Z" fill="#E5F2F7" stroke="#0E7490" stroke-width="2"/>',
                          '<path d="M560 352 V367 H590" fill="none" stroke="#0E7490" stroke-width="3"/>', _text(600, 371, "Condensate", 12, TEAL)])
        else:
            parts.append(_text(560, 366, "Heating coil" if diagram["heating"] else "Sensible cooling coil", 14, color, 500, text_anchor="middle"))
    elif kind == "evaporative":
        parts.append(_rect(492, 169, 136, 149, "#DFF3F5", TEAL, 3))
        for x in range(500, 625, 14):
            parts.append(f'<path d="M{x},174 l8,17 l-8,17 l8,17 l-8,17 l8,17 l-8,17 l8,17 l-8,17" fill="none" stroke="#79BCC7" stroke-width="2"/>')
        parts.extend([_line(493, 159, 628, 159, TEAL, 5), _line(560, 127, 560, 159, TEAL, 3),
                      _text(575, 136, "Water", 12, TEAL), _text(560, 366, "Wetted media", 14, TEAL, 500, text_anchor="middle")])
    elif kind == "humidification":
        parts.append(_line(560, 182, 560, 326, INDIGO, 6))
        for y in range(191, 302, 27):
            parts.extend([_line(560, y, 576, y, INDIGO, 4), f'<path d="M586 {y} q10 -7 17 0 q8 7 17 0" fill="none" stroke="#A5A0E9" stroke-width="2"/>'])
        parts.extend([_line(560, 326, 560, 353, INDIGO, 3), _text(560, 374, "Water vapor + heat", 14, INDIGO, 500, text_anchor="middle")])
    else:
        parts.extend([_rect(486, 196, 148, 94, "#F5F4FF", "#C7C4ED", 6),
                      _text(560, 233, "Δh", 25, INDIGO, 500, text_anchor="middle"),
                      _text(560, 268, "ΔW", 25, INDIGO, 500, text_anchor="middle"),
                      _text(560, 366, "Specified state change", 14, MUTED, 500, text_anchor="middle")])
    return ''.join(parts)


def _mixing_equipment():
    return ('<path d="M276 184 H399 Q420 184 438 203 L511 250 M276 360 H399 Q420 360 438 341 L511 294" stroke="#E2E8F0" stroke-width="52" stroke-linecap="round" fill="none"/>'
            '<path d="M276 184 H399 Q420 184 438 203 L511 250 M276 360 H399 Q420 360 438 341 L511 294" stroke="#F8FAFC" stroke-width="48" stroke-linecap="round" fill="none"/>'
            '<path d="M276 184 H399 Q420 184 438 203 L507 248" stroke="#3F31DE" stroke-width="4" fill="none"/>'
            '<path d="M276 360 H399 Q420 360 438 341 L507 296" stroke="#0E7490" stroke-width="4" fill="none"/>'
            + _rect(505, 214, 178, 115, "#F5F4FF", "#C7C4ED")
            + _arrow(685, 272, 844, INDIGO)
            + _text(594, 262, "AIR MIXING", 13, INDIGO, 600, text_anchor="middle", letter_spacing=".8")
            + _text(594, 289, "mₘ = mₐ + mᵦ", 18, INK, 500, text_anchor="middle"))


def _metrics_svg(metrics, y):
    parts = []
    gap = 12
    width = (WIDTH - 56 - gap * (len(metrics) - 1)) / len(metrics)
    for index, metric in enumerate(metrics):
        x = 28 + index * (width + gap)
        parts.extend([_rect(x, y, width, 72, "#F8FAFC", "none"),
                      _text(x + 16, y + 23, metric["label"], 12, MUTED, 500)])
        value = _num(metric["value"])
        if metric["value"] is not None:
            value += f' {metric["unit"]}'
        parts.append(_text(x + 16, y + 53, value, 20 if len(value) < 25 else 16, INK, 600))
    return ''.join(parts)


def _equations_svg(equations, y):
    parts = []
    for index, equation in enumerate(equations):
        x = 28 + (index % 2) * 544
        top = y + (index // 2) * 100
        parts.extend([_line(x, top, x + 520, top), _text(x, top + 24, equation["label"], 12, MUTED, 600)])
        formula_lines = textwrap.wrap(equation["formula"], 67)
        for row, line in enumerate(formula_lines):
            parts.append(_text(x, top + 46 + row * 18, line, 15, INK, 500))
        substitution_lines = textwrap.wrap(equation["substitution"], 70)
        for row, line in enumerate(substitution_lines):
            parts.append(_text(x, top + 70 + (len(formula_lines) - 1) * 18 + row * 18, line, 13, INDIGO))
    return ''.join(parts)


def _svg(diagram):
    width, height = diagram["width"], diagram["height"]
    units, kind, streams = diagram["units"], diagram["kind"], diagram["streams"]
    identifier = diagram["id"]
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="{identifier}-title {identifier}-description" class="process-diagram-svg">',
             f'<title id="{identifier}-title">{escape(diagram["title"])}</title>',
             f'<desc id="{identifier}-description">{escape(diagram["subtitle"])}. {escape(diagram["note"])}</desc>',
             '<g font-family="Inter, Arial, sans-serif">', _rect(.5, .5, width - 1, height - 1),
             _text(28, 40, diagram["title"], 25, INK, 600), _text(28, 67, diagram["subtitle"], 14, MUTED),
             _text(1092, 38, "PROCESS EQUATIONS", 10, MUTED, 500, text_anchor="end", letter_spacing="1"),
             _line(28, 88, 1092, 88)]
    if kind == "wheel":
        parts.extend([_arrow(276, 184, 844, INDIGO), _arrow(844, 360, 276, TEAL), _wheel_equipment(identifier),
                      _stream_card(streams[0], 28, 110, units), _stream_card(streams[1], 844, 110, units),
                      _stream_card(streams[2], 844, 286, units, TEAL), _stream_card(streams[3], 28, 286, units, TEAL),
                      _text(560, 126, "SUPPLY →", 11, INDIGO, 600, text_anchor="middle", letter_spacing="1"),
                      _text(560, 420, "← EXHAUST", 11, TEAL, 600, text_anchor="middle", letter_spacing="1")])
        metric_y, equation_y = 450, 542
        if diagram.get("purge", {}).get("fraction", 0) > 0:
            parts.append(_purge_branch(diagram))
            metric_y, equation_y = 512, 604
    elif kind == "mixing":
        parts.extend([_mixing_equipment(), _stream_card(streams[0], 28, 110, units),
                      _stream_card(streams[1], 28, 286, units, TEAL), _stream_card(streams[2], 844, 201, units)])
        metric_y, equation_y = 450, 542
    else:
        parts.extend([_ordinary_equipment(diagram), _stream_card(streams[0], 28, 173, units), _stream_card(streams[1], 844, 173, units)])
        metric_y, equation_y = 388, 480
    parts.extend([_metrics_svg(diagram["metrics"], metric_y), _equations_svg(diagram["equations"], equation_y)])
    note_lines = textwrap.wrap(diagram["note"], 150)
    for index, line in enumerate(note_lines):
        parts.append(_text(28, height - 20 - (len(note_lines) - index - 1) * 15, line, 11, MUTED))
    parts.extend(['</g>', '</svg>'])
    return ''.join(parts)


def _in_units(result, unit_system):
    """Convert display values only. Never repeat or alter the solved process."""
    if unit_system is None or unit_system == result["units"]["system"]:
        return result
    if unit_system not in ("SI", "IP"):
        raise ValueError("Process diagram units must be SI or IP.")
    converted = deepcopy(result)
    to_ip = unit_system == "IP"
    enthalpy_factor = 1000 / BTU_PER_LB_TO_J_PER_KG
    factors = {"dry_air_mass_flow": LB_PER_KG * 60, "supply_dry_air_mass_flow": LB_PER_KG * 60,
               "exhaust_dry_air_mass_flow": LB_PER_KG * 60,
               "supply_outlet_dry_air_mass_flow": LB_PER_KG * 60,
               "exhaust_outlet_dry_air_mass_flow": LB_PER_KG * 60,
               "purge_dry_air_mass_flow": LB_PER_KG * 60,
               "supply_outlet_volume_flow": CFM_PER_M3_S, "exhaust_outlet_volume_flow": CFM_PER_M3_S,
               "purge_volume_flow": CFM_PER_M3_S, "enthalpy": enthalpy_factor,
               "delta_enthalpy": enthalpy_factor, "enthalpy_balance_residual": enthalpy_factor,
               "total_load": 3412.14163312794, "sensible_load": 3412.14163312794,
               "latent_load": 3412.14163312794, "exhaust_total_load": 3412.14163312794,
               "delivered_total_load": 3412.14163312794, "delivered_sensible_load": 3412.14163312794,
               "delivered_latent_load": 3412.14163312794, "purge_total_load": 3412.14163312794,
               "water_added_rate": LB_PER_KG, "condensate_rate": LB_PER_KG,
               "moisture_transfer_rate": LB_PER_KG, "exhaust_moisture_transfer_rate": LB_PER_KG,
               "delivered_moisture_transfer_rate": LB_PER_KG,
               "moisture_removed_rate": LB_PER_KG, "specific_volume": 16.01846337396014,
               "density": 1 / 16.01846337396014, "pressure": 1000 / 6894.757293168}

    def values(item):
        if isinstance(item, list):
            for value in item:
                values(value)
        elif isinstance(item, dict):
            for key, value in item.items():
                if isinstance(value, (dict, list)):
                    values(value)
                elif isinstance(value, (int, float)) and not isinstance(value, bool):
                    if key in ("dry_bulb", "wet_bulb", "dew_point", "target_dry_bulb"):
                        item[key] = value * 1.8 + 32 if to_ip else (value - 32) / 1.8
                    elif key in factors:
                        item[key] = value * factors[key] if to_ip else value / factors[key]

    # Leave SI chart geometry and original input records untouched. Only the
    # display result fields consumed by this module need boundary conversion.
    for key in ("states", "segments", "process_steps"):
        values(converted.get(key, []))
    for key in ("dry_air_mass_flow", "pressure"):
        if converted.get(key) is not None:
            converted[key] = converted[key] * factors[key] if to_ip else converted[key] / factors[key]
    if "state_dry_air_mass_flows" in converted:
        factor = factors["dry_air_mass_flow"] if to_ip else 1 / factors["dry_air_mass_flow"]
        converted["state_dry_air_mass_flows"] = [mass * factor if mass is not None else None
                                                 for mass in converted["state_dry_air_mass_flows"]]
    converted["units"] = unit_labels(unit_system)
    converted.pop("process_diagrams", None)
    return converted


def build_process_diagrams(result: dict, unit_system: str | None = None) -> list[dict]:
    """Return equipment schematics and their machine-readable equations.

    A single air state has no equipment process and returns an empty list.
    All states, flow rates and units retain the engine result's unit system.
    """
    result = _in_units(result, unit_system)
    if result.get("kind") == "mixing":
        diagrams = [_mixing_data(result)]
    else:
        diagrams = []
        steps = result.get("process_steps", [])
        for index, segment in enumerate(result.get("segments", [])):
            step = steps[index] if index < len(steps) else {}
            diagrams.append(_wheel_data(result, segment, index) if segment.get("wheel") else _ordinary_data(result, segment, index, step))
    for diagram in diagrams:
        diagram["svg"] = _svg(diagram)
    return diagrams


def render_process_svg(result: dict, unit_system: str | None = None) -> str:
    """Render all equipment steps as one standalone SVG, or '' for one state."""
    diagrams = result.get("process_diagrams") if unit_system is None else None
    if not diagrams or not all(diagram.get("svg") for diagram in diagrams):
        diagrams = build_process_diagrams(result, unit_system)
    if not diagrams:
        return ""
    if len(diagrams) == 1:
        return diagrams[0]["svg"]
    height = sum(diagram["height"] for diagram in diagrams) + 20 * (len(diagrams) - 1)
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{height}" viewBox="0 0 {WIDTH} {height}" role="img">',
             '<title>Process equations and equipment diagrams</title>', f'<rect width="{WIDTH}" height="{height}" fill="white"/>']
    y = 0
    for diagram in diagrams:
        svg = diagram["svg"].replace('<svg ', f'<svg x="0" y="{y}" ', 1)
        parts.append(svg)
        y += diagram["height"] + 20
    return ''.join(parts) + '</svg>'
