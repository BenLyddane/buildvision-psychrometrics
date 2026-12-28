"""Human-readable definitions and the equations used by this service.

Coefficients are checked against the pinned PsychroLib 2.5.0 SI implementation.
This module documents calculations; it never evaluates user inputs.
"""


from psychro.glossary import DEFINITIONS


EQUATIONS = [
    {"id": "relative-humidity", "group": "Air properties", "title": "Relative humidity and vapor pressure", "formula": ["φ = RH / 100", "pv = φ × pws(T)", "RH = 100 × pv / pws(T)"], "note": "φ is a fraction from 0 to 1. pv and pws use the same absolute-pressure units. A change in temperature changes RH even if W stays fixed.", "symbols": "RH: relative humidity (%); pv: water-vapor partial pressure (Pa); pws: saturation vapor pressure (Pa)."},
    {"id": "humidity-ratio", "group": "Air properties", "title": "Humidity ratio", "formula": ["W = 0.621945 × pv / (P − pv)", "pv = P × W / (0.621945 + W)", "Ws(T, P) = 0.621945 × pws(T) / [P − pws(T)]"], "note": "Humidity ratio is on a dry-air mass basis. Air states below 10⁻⁷ kg/kg are rejected. Zero moisture uses that numerical floor only within 0.01 percentage points of zero RH.", "symbols": "W: kg water vapor/kg dry air; Ws: saturated humidity ratio; P: total absolute pressure (Pa)."},
    {"id": "enthalpy", "group": "Air properties", "title": "Moist-air enthalpy and its inverses", "formula": ["h = 1.006 T + W (2501 + 1.86 T)", "W = (h − 1.006 T) / (2501 + 1.86 T)", "T = (h − 2501 W) / (1.006 + 1.86 W)"], "note": "These equations use °C and kJ/kg dry air. The service keeps this SI enthalpy reference in both unit systems. Its IP enthalpy is a unit conversion, not PsychroLib's separate customary IP zero reference.", "symbols": "T: dry-bulb temperature (°C); h: kJ/kg dry air; W: kg/kg dry air."},
    {"id": "specific-volume", "group": "Air properties", "title": "Specific volume, density, and airflow", "formula": ["v = 287.042 (T + 273.15) (1 + 1.607858 W) / P", "ρ = (1 + W) / v", "ṁda = V̇ / v"], "note": "v uses dry-air mass while ρ uses total moist-air mass. Supply volumetric flow at the actual air state if converting to dry-air mass flow.", "symbols": "v: m³/kg dry air; ρ: kg moist air/m³; P: Pa; V̇: m³/s; ṁda: kg dry air/s."},
    {"id": "dew-point", "group": "Air properties", "title": "Dew point", "formula": ["pws(Tdp) = pv", "ln[pws(Tdp)] = ln(pv)"], "note": "PsychroLib numerically inverts its saturation-pressure relation to find Tdp. The same relation uses saturation over ice below the water triple point. Dew point cannot exceed dry bulb for an accepted air state.", "symbols": "Tdp: reported saturation/dew-point temperature (°C); pv: water-vapor partial pressure (Pa)."},
    {"id": "wet-bulb", "group": "Air properties", "title": "Thermodynamic wet bulb", "formula": ["For Twb ≥ 0 °C:", "W = [(2501 − 2.326 Twb) Ws(Twb,P) − 1.006 (T − Twb)] / [2501 + 1.86 T − 4.186 Twb]", "For Twb < 0 °C:", "W = [(2830 − 0.24 Twb) Ws(Twb,P) − 1.006 (T − Twb)] / [2830 + 1.86 T − 2.1 Twb]"], "note": "PsychroLib solves the relevant relation numerically for wet bulb when T, W, and P are known. Wet-bulb lines are not exactly constant-enthalpy lines because the wet-bulb balance accounts for liquid-water or ice enthalpy.", "symbols": "T and Twb: °C; Ws(Twb,P): saturated humidity ratio at wet bulb and total pressure."},
    {"id": "saturation-pressure", "group": "Pressure and saturation", "title": "Saturation vapor pressure", "formula": ["TK = T + 273.15; pws = exp(L)", "For T ≤ 0.01 °C (ice branch):", "L = −5674.5359/TK + 6.3925247 − 0.009677843 TK + 6.2215701×10⁻⁷ TK² + 2.0747825×10⁻⁹ TK³ − 9.484024×10⁻¹³ TK⁴ + 4.1635019 ln(TK)", "For T > 0.01 °C (liquid branch):", "L = −5800.2206/TK + 1.3914993 − 0.048640239 TK + 4.1764768×10⁻⁵ TK² − 1.4452093×10⁻⁸ TK³ + 6.5459673 ln(TK)"], "note": "These are the exact SI coefficients used by PsychroLib 2.5.0. The branch transition is the water triple point, 0.01 °C. exp and ln are natural exponential and natural logarithm.", "symbols": "TK: kelvin; T: °C; pws: Pa. This service accepts dry-bulb temperatures from −80 to 80 °C, subject to physical validation."},
    {"id": "pressure", "group": "Pressure and saturation", "title": "Standard-atmosphere pressure", "formula": ["P = 101325 × (1 − 2.25577×10⁻⁵ z)^(5.2559)"], "note": "Elevation estimates standard atmospheric pressure, not today's barometric pressure. Supply measured absolute pressure when known. Default pressure is 101325 Pa. Enter pressure or elevation, not both.", "symbols": "z: elevation (m); P: Pa. Service limits: −500 to 5500 m elevation and 50 to 120 kPa pressure."},
    {"id": "loads", "group": "Energy and moisture", "title": "Total, sensible, and latent loads", "formula": ["Q̇total = ṁda (h₂ − h₁)", "Q̇sensible = ṁda (1.006 + 1.86 W₁) (T₂ − T₁)", "Q̇latent = Q̇total − Q̇sensible"], "note": "With h in kJ/kg and mass flow in kg/s, the result is kW. Positive adds energy to the air. The split uses entering humidity ratio. Condensate liquid enthalpy is excluded; this is the air-stream load.", "symbols": "1: entering state; 2: leaving state; ṁda: kg dry air/s; Q̇: kW."},
    {"id": "moisture-balance", "group": "Energy and moisture", "title": "Moisture added and condensate removed", "formula": ["ṁwater,net = 3600 ṁda (W₂ − W₁)", "ṁcondensate = 3600 ṁda max(W₁ − W₂, 0)", "ṁwater,added = 3600 ṁda max(W₂ − W₁, 0)"], "note": "These SI output rates are kg/h. For multiple sequential steps, net moisture removal is total condensate minus total water added. The engine does not calculate a condensate drain design.", "symbols": "ṁda: kg dry air/s; W: kg water vapor/kg dry air; positive net water means addition."},
    {"id": "mixing", "group": "Process models", "title": "Adiabatic air mixing", "formula": ["fA = ṁda,A / (ṁda,A + ṁda,B)", "Wmix = fA WA + (1 − fA) WB", "hmix = fA hA + (1 − fA) hB", "Tmix = (hmix − 2501 Wmix) / (1.006 + 1.86 Wmix)"], "note": "Mixing conserves dry air, water vapor, and enthalpy at a single pressure. The fraction is dry-air mass, not volume. Supersaturated mixtures are outside this model.", "symbols": "fA: stream A dry-air mass fraction (0 ≤ fA ≤ 1); h: kJ/kg dry air; T: °C."},
    {"id": "processes", "group": "Process models", "title": "Sensible treatment, coils, and humidification", "formula": ["Sensible treatment: W₂ = W₁; T₂ = specified target", "Specified coil outlet: T₂ = target; pv,₂ = RH₂/100 × pws(T₂)", "Isothermal humidification: T₂ = T₁; W₂ = W₁ + ΔW"], "note": "Cooling coils use your specified leaving dry bulb and RH; they do not infer equipment performance or bypass factor. A cooling step cannot increase T or W. Isothermal humidification holds temperature by definition and is not a steam-injection model.", "symbols": "T: °C; W and ΔW: kg/kg dry air; RH: percent. All resulting states must remain physically valid."},
    {"id": "evaporative", "group": "Process models", "title": "Direct evaporative cooling", "formula": ["Solve hsat(Tas,P) = h₁ for Tas", "T₂ = T₁ − ε (T₁ − Tas)", "h₂ = h₁", "W₂ = (h₁ − 1.006 T₂) / (2501 + 1.86 T₂)"], "note": "This idealized constant-enthalpy model neglects liquid-water sensible enthalpy. The engine locates adiabatic saturation with a deterministic 64-iteration bisection. ε is the approach fraction to that modeled saturation state, not an equipment rating inferred from the inputs.", "symbols": "Tas: modeled adiabatic saturation temperature (°C); ε: efficiency from 0 to 1; hsat uses saturated W."},
    {"id": "conversions", "group": "Units and conventions", "title": "SI and IP conversions", "formula": ["T°F = 1.8 T°C + 32", "Ppsi = PPa / 6894.757293168; zft = zm / 0.3048", "hBtu/lb = hkJ/kg × 1000 / 2326", "QBtu/h = QkW × 3412.14163312794", "ṁlb/min = ṁkg/s × 2.2046226218487757 × 60", "vft³/lb = vm³/kg × 16.01846337396014", "ρlb/ft³ = ρkg/m³ / 16.01846337396014", "Wg/kg = 1000 W; Wgrains/lb = 7000 W"], "note": "Calculations use SI. IP inputs and outputs are converted at the service boundary. W has the same numeric value in kg/kg and lb/lb. Btu/lb values preserve the SI enthalpy reference.", "symbols": "Subscripts name the unit. Water output rates convert kg/h to lb/h using 2.2046226218487757."},
]


def variable(symbol, description, unit, *, air_context=True):
    if not air_context:
        return {"symbol": symbol, "description": description, "unit": unit, "explanation": description}
    parameter = None
    if symbol in ("T", "T₁, T₂", "Tmix"):
        parameter = "dry_bulb"
    elif symbol == "Twb":
        parameter = "wet_bulb"
    elif symbol == "Tdp":
        parameter = "dew_point"
    elif symbol in ("RH", "φ", "RH₂"):
        parameter = "relative_humidity"
    elif symbol.startswith(("W", "ΔW")):
        parameter = "humidity_ratio"
    elif symbol.startswith(("h", "Δh")):
        parameter = "enthalpy"
    elif symbol in ("v", "v₁"):
        parameter = "specific_volume"
    elif symbol == "ρ":
        parameter = "density"
    elif symbol == "P":
        parameter = "pressure"
    elif symbol.startswith("ṁda"):
        parameter = "mass_flow"
    elif symbol.startswith(("Q̇sensible", "Qsensible")):
        parameter = "sensible_load"
    elif symbol.startswith(("Q̇latent", "Qlatent")):
        parameter = "latent_load"
    elif symbol.startswith("Q"):
        parameter = "total_load"
    elif symbol.startswith(("ṁwater", "ṁcondensate")):
        parameter = "water_rate"
    meaning = DEFINITIONS[parameter]["explanation"] if parameter else {
        "pv": "The portion of the air's total pressure produced by its water-vapor molecules. More vapor raises this partial pressure, even when the dry-air portion is unchanged.",
        "pv,₂": "The portion of total pressure produced by water-vapor molecules at the process outlet.",
        "TK": "Temperature measured from absolute zero. Unlike Celsius and Fahrenheit, kelvin starts at the thermodynamic zero of temperature.",
        "CFM": "The volume of air passing a point each minute, in cubic feet. The same CFM can carry different masses of air at different temperatures or altitudes, so the density basis matters.",
        "V̇": "The volume of air flowing past a point per unit time, such as through a duct. Volume flow and mass flow differ because warm or lower-pressure air occupies more space per unit mass.",
        "fA": "The share of combined dry-air mass supplied by stream A. A value of 0.25 means one quarter of the dry-air mass comes from A and three quarters from B; it is not necessarily the same as the airflow-volume share.",
        "ε": "How far the evaporative process approaches its modeled saturation endpoint. A value of 0.8 achieves 80% of the available temperature reduction under this model.",
        "z": "Vertical distance above mean sea level. Higher elevation usually means lower atmospheric pressure and lower air density.",
        "ΔT": "The difference between leaving and entering air temperature. It describes how much the air is heated or cooled, rather than an absolute thermometer reading.",
        "Δgrains": "The change in actual water-vapor content per pound of dry air, expressed in grains. There are 7000 grains in one pound; this is not a relative-humidity percentage.",
    }.get(symbol, "")
    if symbol.startswith("pws"):
        meaning = "The vapor pressure at equilibrium with liquid water or ice at this temperature. It sets the saturation limit used to calculate relative humidity and dew point."
    return {"symbol": symbol, "description": description, "unit": unit,
            "explanation": f"{meaning} {description}".strip() if meaning else description}


EQUATION_DETAILS = {
    "relative-humidity": {
        "explanation": "Relates relative humidity to the water-vapor partial pressure at a known air temperature.",
        "use_when": "Convert a dry-bulb and RH measurement into vapor pressure, or calculate RH from vapor pressure.",
        "unit_basis": "Temperature: °C. Absolute pressure: Pa.",
        "variables": [variable("RH", "Relative humidity, expressed as a percentage of saturation vapor pressure at the same dry-bulb temperature.", "%"), variable("φ", "Relative humidity expressed as a fraction: RH divided by 100.", "0 to 1"), variable("T", "Dry-bulb temperature of the air.", "°C"), variable("pv", "Partial pressure exerted by water vapor in the air mixture.", "Pa"), variable("pws(T)", "Saturation vapor pressure evaluated at dry-bulb temperature T.", "Pa")],
    },
    "humidity-ratio": {
        "explanation": "Converts vapor pressure into the mass of water vapor per unit mass of dry air.",
        "use_when": "Calculate moisture content for an air state or the saturation limit at a specified temperature and pressure.",
        "unit_basis": "Absolute pressure: Pa. Humidity ratio: kg water/kg dry air.",
        "variables": [variable("W", "Mass of water vapor divided by mass of dry air in the mixture.", "kg/kg dry air"), variable("Ws(T, P)", "Humidity ratio of saturated air at temperature T and total pressure P.", "kg/kg dry air"), variable("P", "Total absolute pressure of the dry air and water vapor.", "Pa"), variable("pv", "Water-vapor partial pressure.", "Pa"), variable("pws(T)", "Saturation vapor pressure at temperature T.", "Pa"), variable("T", "Dry-bulb temperature used to evaluate saturation vapor pressure.", "°C")],
    },
    "enthalpy": {
        "explanation": "Combines the dry-air sensible energy and water-vapor energy per unit mass of dry air.",
        "use_when": "Calculate air-stream energy, or solve temperature or humidity ratio when enthalpy is known.",
        "unit_basis": "Temperature: °C. Enthalpy: kJ/kg dry air, using the PsychroLib SI reference.",
        "variables": [variable("h", "Specific enthalpy of the moist-air mixture per unit dry-air mass, relative to the PsychroLib SI reference.", "kJ/kg dry air"), variable("T", "Dry-bulb temperature of the air.", "°C"), variable("W", "Water-vapor mass per unit dry-air mass.", "kg/kg dry air")],
    },
    "specific-volume": {
        "explanation": "Relates moist-air volume, total moist-air density, and dry-air mass flow.",
        "use_when": "Convert measured volumetric airflow to dry-air mass flow at the actual temperature, moisture content, and pressure.",
        "unit_basis": "Temperature: °C. Absolute pressure: Pa. Flow: m³/s and kg dry air/s.",
        "variables": [variable("v", "Volume of the moist-air mixture per unit mass of dry air.", "m³/kg dry air"), variable("ρ", "Total mass of dry air plus water vapor per unit mixture volume.", "kg moist air/m³"), variable("T", "Dry-bulb temperature; adding 273.15 converts it to kelvin.", "°C"), variable("W", "Water-vapor mass per unit dry-air mass.", "kg/kg dry air"), variable("P", "Total absolute pressure of the moist-air mixture.", "Pa"), variable("V̇", "Volumetric airflow measured at the same air state used to calculate v.", "m³/s"), variable("ṁda", "Dry-air mass passing through the process per second, excluding water-vapor mass.", "kg dry air/s")],
    },
    "dew-point": {
        "explanation": "Finds the saturation temperature corresponding to the air's actual water-vapor partial pressure.",
        "use_when": "Determine the temperature at which cooling at constant moisture content first reaches saturation.",
        "unit_basis": "Temperature: °C. Vapor pressure: Pa.",
        "variables": [variable("Tdp", "Temperature at which the saturation relation equals the actual water-vapor partial pressure. The ice branch applies below the water triple point.", "°C"), variable("pv", "Actual water-vapor partial pressure of the air state.", "Pa"), variable("pws(Tdp)", "Saturation vapor pressure evaluated at Tdp.", "Pa")],
    },
    "wet-bulb": {
        "explanation": "Uses the thermodynamic wet-bulb balance to connect temperature, humidity ratio, and pressure.",
        "use_when": "Resolve an air state from dry-bulb and wet-bulb temperatures, or find wet bulb from known moisture content.",
        "unit_basis": "Temperature: °C. Absolute pressure: Pa. Humidity ratio: kg/kg dry air.",
        "variables": [variable("T", "Dry-bulb temperature of the air.", "°C"), variable("Twb", "Thermodynamic wet-bulb temperature. It cannot exceed T for a valid unsaturated state.", "°C"), variable("W", "Actual water-vapor mass per unit dry-air mass.", "kg/kg dry air"), variable("Ws(Twb, P)", "Saturated humidity ratio evaluated at wet-bulb temperature Twb and total pressure P.", "kg/kg dry air"), variable("P", "Total absolute pressure of the air mixture.", "Pa")],
    },
    "saturation-pressure": {
        "explanation": "Evaluates the saturation vapor pressure over ice or liquid water using PsychroLib's ASHRAE coefficients.",
        "use_when": "Calculate the saturation boundary needed for RH, dew point, wet bulb, and humidity-ratio calculations.",
        "unit_basis": "Input temperature: °C. Polynomial temperature: K. Result pressure: Pa.",
        "variables": [variable("T", "Temperature supplied to the saturation-pressure relation.", "°C"), variable("TK", "Absolute temperature: T plus 273.15.", "K"), variable("pws", "Saturation vapor pressure over ice at or below 0.01 °C, or over liquid water above 0.01 °C.", "Pa"), variable("L", "Natural logarithm of the numerical saturation-pressure value expressed in Pa; exp(L) returns that value.", "dimensionless")],
    },
    "pressure": {
        "explanation": "Estimates standard atmospheric pressure from elevation above sea level.",
        "use_when": "Establish the chart pressure when elevation is known and a measured absolute pressure is unavailable.",
        "unit_basis": "Elevation: m. Absolute pressure: Pa.",
        "variables": [variable("z", "Elevation above mean sea level; negative values represent locations below sea level.", "m"), variable("P", "Estimated total absolute pressure under the standard-atmosphere model.", "Pa")],
    },
    "loads": {
        "explanation": "Converts air-state enthalpy and temperature changes into total, sensible, and latent heat-transfer rates.",
        "use_when": "Calculate heating or cooling loads between entering and leaving states at a known dry-air mass flow.",
        "unit_basis": "Temperature: °C. Enthalpy: kJ/kg dry air. Dry-air mass flow: kg/s. Heat rate: kW.",
        "variables": [variable("Q̇total", "Net heat-transfer rate into the air stream. Positive is heating; negative is cooling.", "kW"), variable("Q̇sensible", "Temperature-change contribution using the entering humidity ratio W₁.", "kW"), variable("Q̇latent", "Remaining heat-transfer rate after subtracting sensible from total.", "kW"), variable("ṁda", "Dry-air mass flow through the process.", "kg dry air/s"), variable("h₁, h₂", "Entering and leaving moist-air enthalpies, respectively, on the same reference basis.", "kJ/kg dry air"), variable("T₁, T₂", "Entering and leaving dry-bulb temperatures, respectively.", "°C"), variable("W₁", "Entering water-vapor mass per unit dry-air mass.", "kg/kg dry air")],
    },
    "moisture-balance": {
        "explanation": "Converts changes in humidity ratio into water-addition and condensate-removal rates.",
        "use_when": "Calculate how much water is added or removed as air moves between two specified states.",
        "unit_basis": "Dry-air mass flow: kg/s. Water rates: kg/h. Humidity ratio: kg/kg dry air.",
        "variables": [variable("ṁwater,net", "Net water-vapor addition rate. Positive adds moisture; negative removes it.", "kg/h"), variable("ṁcondensate", "Positive rate of water removed when leaving humidity ratio is lower than entering humidity ratio.", "kg/h"), variable("ṁwater,added", "Positive rate of water added when leaving humidity ratio is higher than entering humidity ratio.", "kg/h"), variable("ṁda", "Dry-air mass flow through the process.", "kg dry air/s"), variable("W₁, W₂", "Entering and leaving water-vapor mass per unit dry-air mass, respectively.", "kg/kg dry air")],
    },
    "mixing": {
        "explanation": "Finds the condition produced by combining two air streams without external heat transfer.",
        "use_when": "Calculate mixed outdoor and return air using each stream's share of total dry-air mass flow.",
        "unit_basis": "Temperature: °C. Enthalpy: kJ/kg dry air. Mixing fractions use dry-air mass.",
        "variables": [variable("fA", "Fraction of total dry-air mass flow supplied by stream A; stream B supplies 1 − fA.", "0 to 1"), variable("ṁda,A, ṁda,B", "Dry-air mass flow in streams A and B, respectively.", "kg dry air/s"), variable("WA, WB", "Water-vapor mass per unit dry-air mass in streams A and B.", "kg/kg dry air"), variable("Wmix", "Water-vapor mass per unit dry-air mass after the two streams mix.", "kg/kg dry air"), variable("hA, hB", "Specific moist-air enthalpies of streams A and B on the same reference basis.", "kJ/kg dry air"), variable("hmix", "Specific moist-air enthalpy of the combined stream.", "kJ/kg dry air"), variable("Tmix", "Dry-bulb temperature of the combined stream.", "°C")],
    },
    "processes": {
        "explanation": "Defines the constraints used for sensible treatment, specified coil outlets, and isothermal humidification.",
        "use_when": "Build a process from a target dry bulb, a specified coil leaving condition, or a specified increase in moisture content.",
        "unit_basis": "Temperature: °C. RH: percent. Humidity ratio: kg/kg dry air.",
        "variables": [variable("T₁, T₂", "Entering and leaving dry-bulb temperatures, respectively.", "°C"), variable("W₁, W₂", "Entering and leaving water-vapor mass per unit dry-air mass, respectively.", "kg/kg dry air"), variable("RH₂", "Specified relative humidity at the coil outlet.", "%"), variable("pv,₂", "Water-vapor partial pressure at the coil outlet.", "Pa"), variable("pws(T₂)", "Saturation vapor pressure evaluated at the coil leaving dry-bulb temperature.", "Pa"), variable("ΔW", "Specified water-vapor mass added per unit dry-air mass during isothermal humidification.", "kg/kg dry air")],
    },
    "evaporative": {
        "explanation": "Models direct evaporative cooling as an approach toward saturation at constant air enthalpy.",
        "use_when": "Calculate an idealized leaving state from the entering state and a specified approach efficiency.",
        "unit_basis": "Temperature: °C. Enthalpy: kJ/kg dry air. Efficiency: fraction.",
        "variables": [variable("Tas", "Modeled adiabatic saturation temperature whose saturated-air enthalpy equals the entering enthalpy.", "°C"), variable("T₁, T₂", "Entering and leaving dry-bulb temperatures, respectively.", "°C"), variable("ε", "Fraction of the dry-bulb temperature approach from T₁ toward Tas.", "0 to 1"), variable("h₁, h₂", "Entering and leaving moist-air enthalpies; this model sets them equal.", "kJ/kg dry air"), variable("hsat(Tas, P)", "Specific enthalpy of saturated air at Tas and total absolute pressure P.", "kJ/kg dry air"), variable("P", "Total absolute pressure throughout the process.", "Pa"), variable("W₂", "Leaving water-vapor mass per unit dry-air mass.", "kg/kg dry air")],
    },
    "conversions": {
        "explanation": "Converts the displayed SI and IP quantities without changing the underlying physical state.",
        "use_when": "Translate inputs or results between unit systems while retaining the service's common enthalpy reference.",
        "unit_basis": "Each subscript identifies the input or output unit.",
        "variables": [variable("T", "Dry-bulb, wet-bulb, or dew-point temperature as specified by the input.", "°C or °F"), variable("P", "Total absolute pressure.", "Pa or psi"), variable("z", "Elevation above mean sea level.", "m or ft"), variable("h", "Moist-air enthalpy per unit dry-air mass, retaining the PsychroLib SI reference.", "kJ/kg or Btu/lb dry air"), variable("Q", "Heat-transfer rate.", "kW or Btu/h"), variable("ṁ", "Dry-air mass flow.", "kg/s or lb/min"), variable("v", "Moist-air volume per unit dry-air mass.", "m³/kg or ft³/lb dry air"), variable("ρ", "Total moist-air mass per unit mixture volume.", "kg/m³ or lb/ft³"), variable("W", "Water-vapor mass per dry-air mass. kg/kg and lb/lb have equal numerical values; g/kg and grains/lb are display scalings.", "kg/kg, lb/lb, g/kg, or grains/lb")],
    },
}

EQUATION_DETAILS["specific-volume"]["variables"] += [
    variable("TK", "Absolute dry-bulb temperature, equal to T in degrees Celsius plus 273.15.", "K"),
    variable("Rda", "Specific gas constant for dry air used by PsychroLib, 287.042.", "J/(kg dry air·K)"),
]
EQUATION_DETAILS["loads"]["variables"] += [
    variable("CFM", "Actual entering volumetric airflow. The calculator divides this by the entering specific volume to obtain dry-air mass flow.", "ft³/min"),
    variable("v₁", "Entering moist-air volume per unit dry-air mass, calculated at entering temperature, RH, and absolute pressure.", "ft³/lb dry air"),
    variable("Δh", "Leaving enthalpy minus entering enthalpy, using the same enthalpy reference for both states.", "kJ/kg or Btu/lb dry air"),
]
EQUATION_DETAILS["processes"]["variables"] += [
    variable("Q", "Air-stream heat-transfer rate, positive for heat added to the air.", "kW"),
    variable("ṁda", "Dry-air mass flow through the process.", "kg/s"),
    variable("h₁, h₂", "Entering and leaving specific moist-air enthalpies on the same reference basis.", "kJ/kg dry air"),
    variable("P", "Total absolute pressure used to resolve the air states.", "Pa"),
]
EQUATION_DETAILS["conversions"]["variables"] += [
    variable("TK", "Absolute temperature in kelvin.", "K"),
    variable("V̇", "Actual volumetric airflow, converted independently of dry-air mass flow.", "m³/s"),
    variable("CFM", "Volumetric airflow in cubic feet per minute.", "ft³/min"),
]
EQUATIONS.append({
    "id": "wheel", "group": "Process models", "title": "Dry and enthalpy heat-recovery wheels",
    "formula": [
        "ṁs = V̇s / vs; ṁe = V̇e / ve; r = ṁe / ṁs",
        "cp = 1.006 + 1.86W; Cs = ṁs cp,s; Ce = ṁe cp,e",
        "Ts,out = Ts,in + εs min(Cs, Ce)/Cs (Te,in − Ts,in)",
        "Ws,out = Ws,in + εl min(ṁs, ṁe)/ṁs (We,in − Ws,in)",
        "Dry wheel: εl = 0",
        "he,core = he,in − (hs,out − hs,in)/r",
        "We,core = We,in − (Ws,out − Ws,in)/r",
        "p = V̇purge / (ṁs vs,out); ṁpurge = p ṁs",
        "ṁs,out = (1 − p) ṁs; ṁe,out = ṁe + ṁpurge",
        "he,out = (ṁe he,core + ṁpurge hs,out) / ṁe,out",
        "We,out = (ṁe We,core + ṁpurge Ws,out) / ṁe,out",
        "Te,out = (he,out − 2501 We,out) / (1.006 + 1.86 We,out)",
        "Q̇total,s = ṁs (hs,out − hs,in); Q̇sensible,s = Cs (Ts,out − Ts,in)",
        "Q̇latent,s = Q̇total,s − Q̇sensible,s; ṁwater,s = 3600 ṁs (Ws,out − Ws,in)",
        "Q̇delivered = (1 − p) Q̇total,s; Q̇purge = p Q̇total,s",
        "V̇s,out = ṁs,out vs,out; V̇e,out = ṁe,out ve,out",
    ],
    "note": "Effectiveness values are operating inputs on the stated minimum-capacity bases. Optional manual purge is a percentage of gross supply outlet airflow or actual volume at that outlet. After core transfer, purge is diverted from supply and mixed adiabatically into exhaust. Entered effectiveness stays fixed; no extra purge-sector exchange or manufacturer performance is inferred. Gross recovery uses supply inlet mass; delivered recovery uses the remaining supply outlet mass. Equal volumetric flows do not imply equal dry-air mass flows. The model conserves total enthalpy and water vapor. Transferred moisture is not condensate. Core and mixed outlets must be unsaturated or exactly saturated. Condensation, frost, leakage, carryover, bypass, pressure loss, motor or fan heat, and desiccant regeneration are outside this model.",
    "symbols": "s: supply; e: return-to-exhaust stream; in/out: inlet/final outlet; core: exhaust before purge mixing; p: gross supply outlet fraction diverted as purge. Heat and moisture rates are positive for addition to the named stream.",
    "sources": [{"label": "EnergyPlus air-to-air sensible-effectiveness reference", "url": "https://bigladdersoftware.com/epx/docs/26-1/engineering-reference/heat-exchangers.html"}],
})
EQUATION_DETAILS["wheel"] = {
    "explanation": "Models sensible transfer in a dry wheel or sensible and moisture transfer in an enthalpy wheel. Optional manual purge reduces delivered supply airflow and mixes into exhaust after core transfer, preserving mass, enthalpy, and moisture.",
    "use_when": "Predict supply and exhaust outlet states, gross and delivered recovery, and outlet airflows from two independent properties at each inlet, airflow on each side, operating effectiveness, and optional purge percentage or actual airflow.",
    "unit_basis": "Temperature: °C. Enthalpy: kJ/kg dry air. Inlet airflows: actual m³/s at each inlet. Purge airflow: actual m³/s at the calculated supply outlet, or fraction of gross supply outlet airflow. Dry-air mass: kg/s. Heat: kW. Water: kg/h. The sensible relation follows the cited method; the moisture-transfer, exhaust conservation, and manual purge conventions are explicitly defined here, not the complete EnergyPlus model.",
    "variables": [
        variable("V̇s, V̇e", "Actual supply and return inlet volume flows at their respective air states.", "m³/s"),
        variable("vs, ve", "Supply and return inlet specific volumes on a dry-air mass basis.", "m³/kg dry air"),
        variable("ṁs, ṁe", "Supply and return inlet dry-air mass flow rates, each equal to its own inlet volume flow divided by specific volume.", "kg dry air/s"),
        variable("p", "Manual purge fraction of gross supply outlet airflow. Equal to the diverted dry-air mass fraction; zero means no purge.", "0 to less than 1"),
        variable("V̇purge", "Actual purge volume measured at the calculated supply outlet state. Enter this or purge percentage, not both.", "m³/s"),
        variable("ṁpurge", "Supply dry-air mass diverted after core transfer and mixed into core exhaust.", "kg dry air/s"),
        variable("ṁs,out, ṁe,out", "Final supply and exhaust dry-air mass flows after purge diversion and mixing.", "kg dry air/s"),
        variable("r", "Return inlet divided by supply inlet dry-air mass flow. One means equal dry-air mass flow.", "dimensionless"),
        variable("cp", "Entering moist-air heat capacity per unit dry-air mass, 1.006 + 1.86W.", "kJ/(kg dry air·K)"),
        variable("Cs, Ce", "Supply and return inlet heat-capacity rates.", "kW/K"),
        variable("εs", "Sensible effectiveness on the minimum entering heat-capacity-rate basis.", "0 to 1"),
        variable("εl", "Moisture effectiveness on the minimum dry-air mass-flow basis. Zero for a dry wheel.", "0 to 1"),
        variable("T", "Dry-bulb temperature at the indexed stream and inlet or outlet.", "°C"),
        variable("W", "Water-vapor mass per unit dry-air mass at the indexed air state.", "kg/kg dry air"),
        variable("h", "Moist-air enthalpy at the indexed air state using the common PsychroLib SI reference.", "kJ/kg dry air"),
        variable("Q̇total,s", "Gross core total heat transfer into supply; core exhaust receives its negative.", "kW"),
        variable("Q̇sensible,s", "Gross core supply temperature-change contribution using supply inlet humidity ratio.", "kW"),
        variable("Q̇latent,s", "Gross core total heat minus gross core sensible heat.", "kW"),
        variable("Q̇delivered", "Signed recovery remaining in delivered supply after purge. Sensible, latent, and moisture delivery use the same remaining mass fraction.", "kW"),
        variable("Q̇purge", "Signed core recovery diverted with purge, equal to gross minus delivered recovery.", "kW"),
        variable("ṁwater,s", "Gross core water vapor transferred into supply; core exhaust receives its negative. This is not condensate.", "kg/h"),
    ],
}
for equation in EQUATIONS:
    equation.update(EQUATION_DETAILS[equation["id"]])


METHODOLOGY = {
    "title": "Psychrometric Equations",
    "version": "PsychroLib 2.5.0 / calculation model 1.0.0",
    "introduction": "Property equations, process balances, units, and assumptions. Equations use SI unless explicitly marked otherwise.",
    "definitions": DEFINITIONS,
    "equations": EQUATIONS,
    "sources": [{"label": "PsychroLib 2.5.0 source", "url": "https://psychrometrics.github.io/psychrolib/_modules/psychrolib.html"},
                {"label": "PsychroLib API reference", "url": "https://psychrometrics.github.io/psychrolib/api_docs.html"},
                {"label": "NIST SP 811 unit conversion factors", "url": "https://www.nist.gov/pml/special-publication-811/nist-guide-si-appendix-b-conversion-factors/nist-guide-si-appendix-b9"}],
    "basis": "PsychroLib documents the ASHRAE Handbook Fundamentals (2017), chapter 1, as its equation basis. Location design conditions are a separate historical EnergyPlus dataset, not the thermodynamic equation source.",
}

# The app and MCP discover the same typed calculator definitions.
from psychro.equation_calculators import CALCULATORS

_shortcut_outputs = {
    "hvac-sensible": [variable("Qsensible", "Sensible heat-transfer rate into the air. Positive means heating and negative means cooling.", "Btu/h")],
    "hvac-total": [variable("Qtotal", "Total air-stream heat-transfer rate. Positive adds energy and negative removes it.", "Btu/h")],
    "hvac-latent": [variable("Qlatent", "Approximate latent heat-transfer rate associated with the humidity-ratio change.", "Btu/h")],
    "hvac-moisture": [variable("ṁwater", "Net water-vapor addition rate. Negative values mean moisture removal.", "lb/h")],
    "hvac-water": [variable("Q", "Heat-transfer rate into the liquid water. Positive adds heat and negative removes heat.", "Btu/h", air_context=False)],
    "hvac-water-tons": [variable("tons", "Signed water heat-rate equivalent, using 12,000 Btu/h per refrigeration ton. This is not an equipment rating.", "refrigeration tons", air_context=False)],
    "hydronic-fluid-heat": [variable("Q", "Sensible heat-transfer rate into the liquid using the supplied density and specific heat.", "Btu/h", air_context=False)],
}
_water_references = {
    "hvac-water": ["Q = 500 × GPM × ΔT", "GPM = Q / (500 × ΔT)", "ΔT = Q / (500 × GPM)"],
    "hvac-water-tons": ["tons = GPM × ΔT / 24", "GPM = 24 × tons / ΔT", "ΔT = 24 × tons / GPM"],
    "hydronic-fluid-heat": ["Q = 60 × ρ × cp × GPM × ΔT", "GPM = Q / (60 × ρ × cp × ΔT)",
                            "ΔT = Q / (60 × ρ × cp × GPM)", "ρ = Q / (60 × cp × GPM × ΔT)",
                            "cp = Q / (60 × ρ × GPM × ΔT)"],
}
for calculator in CALCULATORS:
    entry = next((item for item in EQUATIONS if item["id"] == calculator["equation_id"]), None)
    if entry is None:
        variables = [variable(field["symbol"], field["description"], field["unit"],
                              air_context=calculator["equation_id"] not in _water_references) for field in calculator["inputs"]]
        variables += _shortcut_outputs.get(calculator["equation_id"], [])
        entry = {
            "id": calculator["equation_id"], "group": "Water and hydronics" if calculator["equation_id"] in _water_references else "Practical HVAC", "title": calculator["title"],
            "formula": _water_references.get(calculator["equation_id"], [calculator["formula"]]), "explanation": calculator["explanation"],
            "use_when": calculator["use_when"], "unit_basis": (
                "Flow is US gallons per minute; ΔT is a Fahrenheit temperature difference. Liquid density is lb/US gal and specific heat is Btu/(lb·°F). Heat rates return Btu/h, kW, and refrigeration-ton equivalents."
                if calculator["equation_id"] in _water_references else
                "IP inputs. Moisture rates return lb/h and kg/h." if calculator["equation_id"] == "hvac-moisture" else
                "IP inputs. Heat rates return Btu/h, kW, and refrigeration-ton equivalents."),
            "variables": variables, "symbols": "; ".join(f"{item['symbol']}: {item['description']} ({item['unit']})" for item in variables),
            "note": " ".join(calculator["assumptions"]), "sources": calculator["sources"],
        }
        EQUATIONS.append(entry)
    entry.setdefault("calculators", []).append(calculator)
METHODOLOGY["calculators"] = CALCULATORS
