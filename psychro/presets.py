"""Illustrative, explicit default scenarios shared by the UI and AI clients."""
from copy import deepcopy

PRESETS = {
    "cooling": {"name": "Cooling + reheat", "mode": "process", "description": "Cool humid outdoor air to 13 C at 95% RH, then use hot gas reheat to warm supply air to 22 C.", "request": {"initial": {"label": "Outdoor air", "dry_bulb": 35, "relative_humidity": 50}, "steps": [{"kind": "cooling_coil", "target_dry_bulb": 13, "relative_humidity": 95, "label": "Cooling coil outlet"}, {"kind": "sensible", "heat_source": "hot_gas_reheat", "target_dry_bulb": 22, "label": "Supply air"}]}},
    "heating": {"name": "Sensible heating", "mode": "process", "description": "Heat 5 C outdoor air to 28 C without adding moisture.", "request": {"initial": {"label": "Outdoor air", "dry_bulb": 5, "relative_humidity": 70}, "steps": [{"kind": "sensible", "target_dry_bulb": 28, "label": "Supply air"}]}},
    "dehumidification": {"name": "Cooling + dehumidification", "mode": "process", "description": "Cool 30 C, 65% RH entering air to 12 C at 95% RH.", "request": {"initial": {"label": "Entering air", "dry_bulb": 30, "relative_humidity": 65}, "steps": [{"kind": "cooling_coil", "target_dry_bulb": 12, "relative_humidity": 95, "label": "Cooling coil outlet"}]}},
    "evaporative": {"name": "Evaporative cooling", "mode": "process", "description": "Cool hot, dry air at constant moist-air enthalpy with 80% adiabatic saturation effectiveness.", "request": {"initial": {"label": "Outdoor air", "dry_bulb": 38, "relative_humidity": 20}, "steps": [{"kind": "evaporative", "efficiency": 0.8, "label": "Supply air"}]}},
    "mixing": {"name": "Air mixing", "mode": "mixing", "description": "Combine Stream A at 35 C and Stream B at 24 C into one mixed-air outlet, at equal dry-air mass flow. Fraction is mass-based, not volumetric.", "request": {"stream_a": {"label": "Stream A", "dry_bulb": 35, "relative_humidity": 50}, "stream_b": {"label": "Stream B", "dry_bulb": 24, "relative_humidity": 50}, "fraction_a": 0.5}},
    "humidification": {"name": "Isothermal humidification", "mode": "process", "description": "Add 0.003 kg of water per kg of dry air at a constant 22 C. External heat maintains temperature; this is not a steam-injection model.", "request": {"initial": {"label": "Entering air", "dry_bulb": 22, "relative_humidity": 25}, "steps": [{"kind": "humidification", "delta_humidity_ratio": 0.003, "label": "Humidified air"}]}},
    "dry_wheel": {"name": "Dry sensible wheel", "mode": "process", "description": "Recover sensible heat between 35 C supply inlet and 24 C return air inlet at 75% sensible effectiveness and equal dry-air mass flow. No moisture transfer.", "request": {"initial": {"label": "Supply inlet", "dry_bulb": 35, "relative_humidity": 35}, "steps": [{"kind": "wheel", "wheel_type": "dry", "exhaust": {"label": "Return air inlet", "dry_bulb": 24, "relative_humidity": 45}, "sensible_effectiveness": 0.75, "exhaust_flow_ratio": 1, "label": "Supply outlet"}]}},
    "enthalpy_wheel": {"name": "Enthalpy recovery wheel", "mode": "process", "description": "Transfer heat and water vapor between 35 C, 50% RH supply inlet and 24 C, 45% RH return air inlet, with 75% sensible and 65% latent effectiveness and equal dry-air mass flow.", "request": {"initial": {"label": "Supply inlet", "dry_bulb": 35, "relative_humidity": 50}, "steps": [{"kind": "wheel", "wheel_type": "enthalpy", "exhaust": {"label": "Return air inlet", "dry_bulb": 24, "relative_humidity": 45}, "sensible_effectiveness": 0.75, "latent_effectiveness": 0.65, "exhaust_flow_ratio": 1, "label": "Supply outlet"}]}},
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
            if "exhaust" in step:
                step["exhaust"]["dry_bulb"] = step["exhaust"]["dry_bulb"] * 9 / 5 + 32
    preset["id"] = name
    preset["note"] = "Illustrative defaults, not project design requirements. Replace conditions and flow with your actual design inputs."
    return preset

