"""Illustrative, explicit default scenarios shared by the UI and AI clients."""
from copy import deepcopy

PRESETS = {
    "cooling": {"name": "Cooling + reheat", "mode": "process", "description": "Cool humid outdoor air to 13 C at 95% RH, then sensibly reheat to 22 C.", "request": {"initial": {"label": "Outdoor air", "dry_bulb": 35, "relative_humidity": 50}, "steps": [{"kind": "cooling_coil", "target_dry_bulb": 13, "relative_humidity": 95, "label": "Coil leaving"}, {"kind": "sensible", "target_dry_bulb": 22, "label": "Supply air"}]}},
    "heating": {"name": "Sensible heating", "mode": "process", "description": "Heat 5 C outdoor air to 28 C without adding moisture.", "request": {"initial": {"label": "Outdoor air", "dry_bulb": 5, "relative_humidity": 70}, "steps": [{"kind": "sensible", "target_dry_bulb": 28, "label": "Supply air"}]}},
    "dehumidification": {"name": "Cooling + dehumidification", "mode": "process", "description": "Cool 30 C, 65% RH entering air to 12 C at 95% RH.", "request": {"initial": {"label": "Entering air", "dry_bulb": 30, "relative_humidity": 65}, "steps": [{"kind": "cooling_coil", "target_dry_bulb": 12, "relative_humidity": 95, "label": "Coil leaving"}]}},
    "evaporative": {"name": "Evaporative cooling", "mode": "process", "description": "Cool hot, dry air at constant moist-air enthalpy with 80% adiabatic saturation effectiveness.", "request": {"initial": {"label": "Outdoor air", "dry_bulb": 38, "relative_humidity": 20}, "steps": [{"kind": "evaporative", "efficiency": 0.8, "label": "Supply air"}]}},
    "mixing": {"name": "Air mixing", "mode": "mixing", "description": "Mix 35 C outdoor air and 24 C return air at equal dry-air mass flow. Fraction is mass-based, not volumetric.", "request": {"stream_a": {"label": "Outdoor air", "dry_bulb": 35, "relative_humidity": 50}, "stream_b": {"label": "Return air", "dry_bulb": 24, "relative_humidity": 50}, "fraction_a": 0.5}},
    "humidification": {"name": "Isothermal humidification", "mode": "process", "description": "Add 0.003 kg of water per kg of dry air at a constant 22 C. External heat maintains temperature; this is not a steam-injection model.", "request": {"initial": {"label": "Entering air", "dry_bulb": 22, "relative_humidity": 25}, "steps": [{"kind": "humidification", "delta_humidity_ratio": 0.003, "label": "Humidified air"}]}},
}


def list_presets():
    return [{"id": key, "name": value["name"], "mode": value["mode"], "description": value["description"]} for key, value in PRESETS.items()]


def get_preset(name: str, units: str = "SI"):
    if name not in PRESETS or units not in ("SI", "IP"):
        raise ValueError("Choose a supported preset and units SI or IP.")
    preset = deepcopy(PRESETS[name])
    request = preset["request"]
    request.update(units=units, title=preset["name"], elevation=0, dry_air_mass_flow=1 if units == "SI" else 132.27735731092654)
    if units == "IP":
        for key in ("initial", "stream_a", "stream_b"):
            if key in request:
                request[key]["dry_bulb"] = request[key]["dry_bulb"] * 9 / 5 + 32
        for step in request.get("steps", []):
            if "target_dry_bulb" in step:
                step["target_dry_bulb"] = step["target_dry_bulb"] * 9 / 5 + 32
    preset["id"] = name
    preset["note"] = "Illustrative defaults, not project design requirements. Replace conditions and flow with your actual design inputs."
    return preset

