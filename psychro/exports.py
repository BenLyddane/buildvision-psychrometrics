"""Branded, deterministic report and presentation exports. No runtime disk writes."""
from __future__ import annotations

import datetime as dt
from functools import lru_cache
from io import BytesIO
from pathlib import Path
import re
import zipfile
from xml.sax.saxutils import escape

import resvg_py
from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches, Pt
from reportlab.lib import colors
from reportlab.lib.pagesizes import landscape, A3, A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import (Image as PDFImage, Paragraph, BaseDocTemplate, Frame,
                               PageTemplate, NextPageTemplate, Spacer, Table,
                               TableStyle, PageBreak)

from psychro.charts import WIDTH as CHART_WIDTH, chart_geometry, render_svg
from psychro.process_visuals import build_process_diagrams
from psychro.service import render_png

ROOT = Path(__file__).resolve().parent.parent
NAVY = "1E1A4D"
INDIGO = "3F31DE"
MUTED = "64748B"
BORDER = "E2E8F0"
PALE = "F5F4FF"
WHITE = "FFFFFF"
STAMP = dt.datetime(2000, 1, 1, 0, 0, 0)


def _clean(text):
    # JSON strings can contain characters forbidden in XML. Normalize before
    # writing PowerPoint metadata, text or notes, as well as PDF paragraphs.
    # Keep the same replacement used by the SVG chart renderer.
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "�", str(text))
    return text.replace("\u2014", ": ")


def _plain(value):
    return " ".join(_clean(value).split())


def _num(value, places=2):
    places = max(0, min(places, 6))
    if value is None:
        return "Not supplied"
    if value == 0:
        return f"{0:.{places}f}"
    if abs(value) < .5 * 10 ** -places or abs(value) >= 10_000_000:
        return f"{value:.3g}"
    return f"{value:,.{places}f}"


def _humidity_unit(units):
    return "grains/lb dry air" if units["system"] == "IP" else "g/kg dry air"


def _humidity_num(value, units):
    return _num(value * (7000 if units["system"] == "IP" else 1000))


@lru_cache(maxsize=1)
def _logo():
    source = (ROOT / "data" / "brand" / "buildvision-full-color.svg").read_text()
    return resvg_py.svg_to_bytes(svg_string=source, width=1200)


@lru_cache(maxsize=1)
def _fonts():
    pdfmetrics.registerFont(TTFont("BVInter", str(ROOT / "data/fonts/static-Inter-Regular.ttf")))
    pdfmetrics.registerFont(TTFont("BVInterBold", str(ROOT / "data/fonts/static-Inter-Semibold.ttf")))
    return "BVInter", "BVInterBold"


def _image(result, scale=3):
    return render_png(result.get("chart_svg") or render_svg(result), scale=scale)


def _diagrams(result):
    """Allow engine-only callers to export the same process visuals as REST."""
    diagrams = result.get("process_diagrams")
    return diagrams if diagrams and all(diagram.get("svg") for diagram in diagrams) else build_process_diagrams(result)


def _diagram_notes(diagram):
    lines = [diagram["title"]]
    for equation in diagram.get("equations", []):
        lines.extend(str(equation[key]) for key in ("label", "formula", "substitution") if equation.get(key))
    return lines


def _summary(result):
    units = result["units"]
    if result.get("kind") == "mixing":
        mixing = result["mixing"]
        return [("STREAM A", f'{mixing["fraction_a"] * 100:.1f}%', "of dry-air mass"),
                ("STREAM B", f'{mixing["fraction_b"] * 100:.1f}%', "of dry-air mass"),
                ("PRESSURE", _num(result["pressure"], 3), units["pressure"])]
    segments = result.get("segments", [])
    if not segments:
        state = result["states"][0]
        return [("DRY BULB", _num(state["dry_bulb"]), units["temperature"]),
                ("RELATIVE HUMIDITY", _num(state["relative_humidity"], 1), "%"),
                ("ENTHALPY", _num(state["enthalpy"]), units["enthalpy"])]
    total = None if result.get("dry_air_mass_flow") is None else sum(s["total_load"] for s in segments)
    sensible = None if total is None else sum(s["sensible_load"] for s in segments)
    water = None if total is None else sum(s["condensate_rate"] for s in segments)
    has_purge = any(segment.get("wheel", {}).get("purge_fraction", 0) > 0 for segment in segments)
    return [("CORE + DOWNSTREAM HEAT" if has_purge else "NET HEAT TRANSFER", _num(total), units["load"]),
            ("SENSIBLE HEAT", _num(sensible), units["load"]),
            ("CONDENSATE REMOVED", _num(water), units["water_rate"])]


def _basis(result):
    engine = result["engine"]
    facts = [
        f'Engine: {engine["name"]} {engine["version"]}. {engine.get("reference", "")}.',
        f'Pressure: {_num(result["pressure"], 3)} {result["units"]["pressure"]}. Basis: {result.get("pressure_basis", "specified")}.',
        f'Dry-air mass flow: {_num(result.get("dry_air_mass_flow"), 4)} {result["units"]["mass_flow"]}.' if result.get("dry_air_mass_flow") is not None else "No dry-air mass flow supplied. Heat loads and water rates are not determined.",
    ]
    facts.extend(result.get("assumptions", []))
    facts.append(f'Calculation ID: {result.get("calculation_id", "unavailable")}')
    return facts


def _condition_rows(result):
    units = result["units"]
    engine = result["engine"]
    rows = [
        ["Parameter", "Value"],
        ["Property model", f'{engine["name"]} {engine["version"]}'],
        ["Unit system", units["system"]],
        [f'Pressure ({units["pressure"]})', _num(result["pressure"], 3)],
        ["Pressure basis", result.get("pressure_basis", "specified")],
        [f'Dry-air mass flow ({units["mass_flow"]})', _num(result.get("dry_air_mass_flow"), 4)],
        ["Enthalpy reference", "PsychroLib SI"],
    ]
    if any(step.get("heat_source") == "hot_gas_reheat" for step in result.get("process_steps", [])):
        rows.extend([
            ["Reheat source", "Hot gas reheat"],
            ["Reheat model", "Air-side load; refrigerant capacity excluded"],
        ])
    if result.get("mixing"):
        mix = result["mixing"]
        rows.extend([
            ["Mixing model", "Adiabatic; dry-air mass fractions"],
            ["Stream A / Stream B", f'{mix["fraction_a"] * 100:.1f}% / {mix["fraction_b"] * 100:.1f}%'],
        ])
    return rows


def _state_rows(states, units, offset=0, additional=False):
    properties = ([
        ("dew_point", "Dew point", units["temperature"], 2),
        ("specific_volume", "Specific volume", units["specific_volume"], 4),
        ("density", "Moist-air density", units["density"], 4),
    ] if additional else [
        ("dry_bulb", "Dry bulb", units["temperature"], 2),
        ("wet_bulb", "Wet bulb", units["temperature"], 2),
        ("relative_humidity", "RH", "%", 1),
        ("humidity_ratio", "Humidity ratio", _humidity_unit(units), 2),
        ("enthalpy", "Enthalpy", units["enthalpy"], 2),
    ])
    rows = [["Air state", *[f"{label}\n{unit}" for _, label, unit, _ in properties]]]
    for index, state in enumerate(states):
        rows.append([f'{offset + index + 1}. {_plain(state["label"])}', *[
            _humidity_num(state[key], units) if key == "humidity_ratio" else _num(state[key], places)
            for key, _, _, places in properties
        ]])
    return rows


def _process_rows(segments, units, mass_flow=None):
    rows = [["Process", f'Total\n{units["load"]}', f'Sensible\n{units["load"]}',
             f'Latent\n{units["load"]}', f'Condensate\n{units["water_rate"]}',
             f'Water added\n{units["water_rate"]}', f'Dry-air flow\n{units["mass_flow"]}']]
    for segment in segments:
        rows.append([f'{segment["from"] + 1} to {segment["to"] + 1}', *[
            _num(segment.get(key)) for key in ("total_load", "sensible_load", "latent_load",
                                               "condensate_rate", "water_added_rate")
        ], _num(segment.get("dry_air_mass_flow", mass_flow))])
    return rows


def _source_lines(result):
    lines = ["PsychroLib documentation: https://psychrometrics.github.io/psychrolib/api_docs.html"]
    if any(segment.get("wheel") for segment in result.get("segments", [])):
        lines.append("Effectiveness model reference: https://bigladdersoftware.com/epx/docs/22-1/engineering-reference/heat-exchangers.html")
    if any(segment.get("wheel", {}).get("effectiveness_mode") == "total" for segment in result.get("segments", [])):
        lines.append("Total-effectiveness definition: https://handbook.ashrae.org/handbooks/S24/SI/S24_Ch26/S24_Ch26_si.aspx")
    # Cite weather data only when an actual source is attached to this result.
    location = result.get("location") or result.get("location_context")
    if isinstance(location, dict) and isinstance(location.get("source"), dict):
        source = location["source"]
        lines.extend([f'Location: {location.get("name", "")}. {source.get("dataset", "")}.', source.get("url", "")])
    return [line for line in lines if line]


def _wheel_state_rows(result, segment):
    units = result["units"]
    wheel = segment["wheel"]
    states = [result["states"][segment["from"]], result["states"][segment["to"]],
              wheel["exhaust_inlet"], wheel["exhaust_outlet"]]
    rows = [["Air property", "Outside air (OA)", "Supply outlet (SA)", "Return air inlet (RA)", "Exhaust outlet (EA)"]]
    for key, label, unit, places in [
        ("dry_bulb", "Dry bulb", "temperature", 2),
        ("wet_bulb", "Wet bulb", "temperature", 2),
        ("dew_point", "Dew point", "temperature", 2),
        ("relative_humidity", "Relative humidity", "relative_humidity", 1),
        ("humidity_ratio", "Humidity ratio", "humidity_ratio", 6),
        ("enthalpy", "Enthalpy", "enthalpy", 2),
        ("specific_volume", "Specific volume", "specific_volume", 4),
        ("density", "Moist-air density", "density", 4),
    ]:
        display_unit = _humidity_unit(units) if key == "humidity_ratio" else units[unit]
        values = [_humidity_num(state[key], units) if key == "humidity_ratio" else _num(state[key], places) for state in states]
        rows.append([f'{label} ({display_unit})', *values])
    masses = [wheel["supply_dry_air_mass_flow"], wheel.get("supply_outlet_dry_air_mass_flow", wheel["supply_dry_air_mass_flow"]),
              wheel["exhaust_dry_air_mass_flow"], wheel.get("exhaust_outlet_dry_air_mass_flow", wheel["exhaust_dry_air_mass_flow"])]
    rows.append([f'Dry-air flow ({units["mass_flow"]})', *[_num(mass, 4) for mass in masses]])
    volume_unit = "CFM" if units["system"] == "IP" else "m³/s"
    rows.append([f'Actual airflow ({volume_unit})',
                 *[_num(mass * state["specific_volume"] if mass is not None else None, 4)
                   for mass, state in zip(masses, states)]])
    return rows


def _wheel_settings(wheel):
    effectiveness = (f'Total effectiveness: {_num(wheel["total_effectiveness"] * 100, 1)}% | '
                     if wheel.get("effectiveness_mode") == "total" else
                     f'Sensible effectiveness: {_num(wheel["sensible_effectiveness"] * 100, 1)}% | '
                     f'Latent effectiveness: {_num(wheel["latent_effectiveness"] * 100, 1)}% | ')
    return effectiveness + f'Exhaust/supply dry-air mass ratio: {_num(wheel["exhaust_flow_ratio"], 4)}'


def _purge_caption(wheel, units):
    volume_unit = "CFM" if units["system"] == "IP" else "m³/s"
    return (f'Purge: {_num(wheel["purge_fraction"] * 100)}% of gross supply dry-air mass flow | '
            f'{_num(wheel["purge_volume_flow"])} {volume_unit} actual at supply outlet | '
            f'{_num(wheel["purge_dry_air_mass_flow"], 4)} {units["mass_flow"]}')


def _purge_transfer_rows(wheel, units):
    rows = [["Transfer", "Gross core", "Delivered supply", "Diverted with purge"]]
    for key, label, unit in [("total_load", "Total heat", units["load"]),
                             ("sensible_load", "Sensible heat", units["load"]),
                             ("latent_load", "Latent heat", units["load"]),
                             ("moisture_transfer_rate", "Water vapor", units["water_rate"])]:
        gross, delivered = wheel[key], wheel[f"delivered_{key}"]
        rows.append([f'{label} ({unit})', _num(gross), _num(delivered), _num(gross - delivered)])
    return rows


def render_report(result: dict) -> bytes:
    """Return a branded PDF with chart, readable tables, and calculation basis."""
    regular, bold = _fonts()
    output = BytesIO()
    page_w, page_h = landscape(A4)
    margin = 42
    content_w = page_w - margin * 2
    doc = BaseDocTemplate(output, pagesize=landscape(A3), leftMargin=margin,
                            rightMargin=margin, topMargin=79, bottomMargin=43,
                            title=_clean(_plain(result["title"])), author="BuildVision",
                            subject="Psychrometric calculation report")
    body = ParagraphStyle("body", fontName=regular, fontSize=9, leading=13, textColor=colors.HexColor("#" + NAVY), spaceAfter=6)
    small = ParagraphStyle("small", parent=body, fontSize=8, leading=11, textColor=colors.HexColor("#" + MUTED))
    title = ParagraphStyle("title", parent=body, fontName=bold, fontSize=23, leading=28, spaceAfter=10)
    heading = ParagraphStyle("heading", parent=body, fontName=bold, fontSize=17, leading=23, spaceAfter=12)
    headcell = ParagraphStyle("headcell", parent=body, fontName=bold, fontSize=8, leading=11, textColor=colors.white)
    cell = ParagraphStyle("cell", parent=body, fontSize=9, leading=12, spaceAfter=0)
    def p(text, style=body): return Paragraph(escape(_clean(text)), style)
    def table(rows, widths):
        content = [[p(value, headcell if index == 0 else cell) for value in row] for index, row in enumerate(rows)]
        tbl = Table(content, colWidths=widths, repeatRows=1, hAlign="LEFT")
        tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#" + NAVY)),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFC")]),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9),
            ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ("LINEBELOW", (0, 0), (-1, -1), 0.35, colors.HexColor("#" + BORDER)),
        ]))
        return tbl
    def chrome(c, _doc):
        current_w, current_h = c._pagesize
        c.saveState()
        c.drawImage(__import__("reportlab.lib.utils", fromlist=["ImageReader"]).ImageReader(BytesIO(_logo())), margin, current_h - 46, width=126, height=20.8, mask="auto")
        c.setFillColor(colors.HexColor("#" + MUTED)); c.setFont(regular, 9)
        c.drawRightString(current_w - margin, current_h - 39, "PSYCHROMETRICS  /  CALCULATION REPORT")
        c.setStrokeColor(colors.HexColor("#" + BORDER)); c.line(margin, current_h - 61, current_w - margin, current_h - 61)
        c.setFont(regular, 7)
        c.drawString(margin, 22, f'BuildVision Psychrometrics | {result.get("calculation_id", "")[:16]}')
        c.drawRightString(current_w - margin, 22, f"{_doc.page}")
        c.restoreState()
    chart_page_w, chart_page_h = landscape(A3)
    chart_frame_h = chart_page_h - 79 - 43
    doc.addPageTemplates([
        PageTemplate(id="chart", pagesize=landscape(A3), onPage=chrome,
                     frames=[Frame(margin, 43, chart_page_w - margin * 2, chart_frame_h,
                                   leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)]),
        PageTemplate(id="body", pagesize=(page_w, page_h), onPage=chrome,
                     frames=[Frame(margin, 43, content_w, page_h - 79 - 43,
                                   leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)]),
    ])
    class StableCanvas(canvas.Canvas):
        def __init__(self, *args, **kwargs):
            kwargs["invariant"] = 1
            super().__init__(*args, **kwargs)
    image = _image(result)
    iw, ih = Image.open(BytesIO(image)).size
    chart_h = min(chart_frame_h, (chart_page_w - margin * 2) * ih / iw)
    chart_w = chart_h * iw / ih
    chart = PDFImage(BytesIO(image), width=chart_w, height=chart_h)
    chart.hAlign = "CENTER"
    units = result["units"]
    story = [chart, NextPageTemplate("body")]
    for diagram in _diagrams(result):
        diagram_image = render_png(diagram["svg"], scale=3)
        dw, dh = Image.open(BytesIO(diagram_image)).size
        available_h = page_h - 79 - 43
        fit = min(content_w / dw, available_h / dh)
        drawing = PDFImage(BytesIO(diagram_image), width=dw * fit, height=dh * fit)
        drawing.hAlign = "CENTER"
        story.extend([PageBreak(), drawing])
    story.extend([PageBreak(), p("State properties", heading),
             p(_plain(result["title"]), body),
             p(f'{len(result["states"])} air states | {units["system"]} units | {_num(result["pressure"], 3)} {units["pressure"]}', small)])
    summaries = [[p(label, small), p(value, ParagraphStyle("stat", parent=heading, fontSize=20, leading=25)), p(unit, small)] for label, value, unit in _summary(result)]
    cards = Table([summaries], colWidths=[content_w / 3] * 3)
    cards.setStyle(TableStyle([("BACKGROUND", (0,0),(-1,-1),colors.HexColor("#"+PALE)),("BOX",(0,0),(-1,-1),0.5,colors.HexColor("#"+BORDER)),("VALIGN",(0,0),(-1,-1),"TOP"),("LEFTPADDING",(0,0),(-1,-1),14),("TOPPADDING",(0,0),(-1,-1),8),("BOTTOMPADDING",(0,0),(-1,-1),8)]))
    story.extend([table(_state_rows(result["states"], units), [content_w * value for value in [.30,.12,.12,.08,.19,.19]]),
                  Spacer(1, 12),
                  table(_state_rows(result["states"], units, additional=True), [content_w * value for value in [.40,.16,.22,.22]]),
                  Spacer(1, 12), p("Humidity ratio, enthalpy and specific volume basis: dry-air mass | Density basis: moist-air mass | Enthalpy reference: PsychroLib SI", small)])
    for segment in result.get("segments", []):
        if not segment.get("wheel"):
            continue
        wheel = segment["wheel"]
        name = "Dry sensible wheel" if wheel["wheel_type"] == "dry" else "Enthalpy recovery wheel"
        story.extend([PageBreak(), p(f'{name}: step {segment["to"]}', heading),
                      p(_wheel_settings(wheel), small),
                      table(_wheel_state_rows(result, segment), [content_w * value for value in [.32, .17, .17, .17, .17]]),
                      Spacer(1, 12)])
        rows = [[f'Total heat ({units["load"]})', f'Sensible heat ({units["load"]})',
                 f'Latent heat ({units["load"]})', f'Vapor transfer ({units["water_rate"]})'],
                [_num(wheel[key]) for key in ("total_load", "sensible_load", "latent_load", "moisture_transfer_rate")]]
        story.extend([table(rows, [content_w / 4] * 4), Spacer(1, 10),
                      p("Transfer basis: supply, before purge | Core exhaust transfer: opposite sign | Water transfer: vapor", small),
                      p("Total effectiveness basis: minimum dry-air mass flow and inlet enthalpy difference. Moisture effectiveness is assumed equal to total to estimate outlet states."
                        if wheel.get("effectiveness_mode") == "total" else
                        "Sensible effectiveness basis: minimum inlet heat-capacity rate | Latent effectiveness basis: minimum dry-air mass flow", small),
                      p("Excluded: condensation, frost, seal leakage, carryover/EATR, purge-angle performance, pressure loss, motor heat, speed-control effects", small)])
        if wheel.get("purge_fraction", 0) > 0:
            story.extend([PageBreak(), p(f'Wheel purge and delivered recovery: step {segment["to"]}', heading),
                          p(_purge_caption(wheel, units)),
                          table(_purge_transfer_rows(wheel, units), [content_w / 4] * 4), Spacer(1, 12),
                          p("Purge model: supply-to-exhaust diversion; adiabatic mixing; fixed effectiveness", small),
                          p("Excluded: additional purge-sector exchange, EATR, seal leakage, purge-angle performance, pressure effects", small),
                          p("Process load total: gross core + downstream | Downstream flow: delivered supply", small)])
    segments = result.get("segments", [])
    section = "Process loads" if segments else "Mixing data" if result.get("mixing") else "Calculation conditions"
    story.extend([PageBreak(), p(section, heading), cards, Spacer(1, 14)])
    if segments:
        story.extend([table(_process_rows(segments, units, result.get("dry_air_mass_flow")), [content_w / 7] * 7), Spacer(1, 8),
                      p("Heat sign: + added / - removed | Liquid condensate enthalpy: excluded", small),
                      p("Water added includes vapor transferred into supply by recovery wheels. Wheel vapor removed is transferred to exhaust, not condensate."
                        if any(segment.get("wheel") for segment in segments) else
                        "Water added: moisture addition to air | Condensate: liquid water removed", small),
                      p("Sensible heat basis: inlet humidity ratio | Latent heat: total - sensible", small)])
    else:
        story.append(p("Process loads: not applicable", small))
    if len(segments) > 6:
        story.extend([PageBreak(), p("Calculation conditions", heading)])
    story.extend([table(_condition_rows(result), [content_w * .35, content_w * .65]), Spacer(1, 8),
                  p(f'Calculation ID: {result.get("calculation_id", "unavailable")}', small),
                  p("References", ParagraphStyle("references", parent=small, fontName=bold))])
    story.extend(p(line, small) for line in _source_lines(result))
    doc.build(story, canvasmaker=StableCanvas)
    return output.getvalue()


def _rgb(hex_color): return RGBColor.from_string(hex_color)


def render_slides(result: dict) -> bytes:
    """Return a wide-screen PPTX. Text and tables remain editable in PowerPoint."""
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333333), Inches(7.5)
    props = prs.core_properties
    props.title = _clean(_plain(result["title"]))
    props.subject = "Psychrometric calculation results"
    props.author = "BuildVision"
    props.last_modified_by = "BuildVision"
    props.created = props.modified = STAMP
    props.revision = 1
    logo = _logo()
    chart_image = _image(result)
    units = result["units"]
    def text(slide, value, x, y, w, h, size=16, color=NAVY, bold=False):
        shape = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        tf = shape.text_frame; tf.clear(); tf.word_wrap = True
        tf.margin_left = tf.margin_right = 0
        tf.margin_top = tf.margin_bottom = 0
        for index, line in enumerate(_clean(value).split("\n")):
            p = tf.paragraphs[0] if index == 0 else tf.add_paragraph()
            p.text = line; p.font.name = "Arial"; p.font.size = Pt(size)
            p.font.bold = bold; p.font.color.rgb = _rgb(color)
            p.space_after = Pt(5)
        return shape
    def new_slide(title, eyebrow="CALCULATION RESULTS"):
        slide = prs.slides.add_slide(prs.slide_layouts[6])
        slide.background.fill.solid(); slide.background.fill.fore_color.rgb = _rgb(WHITE)
        slide.shapes.add_picture(BytesIO(logo), Inches(.55), Inches(.36), width=Inches(1.7))
        text(slide, "PSYCHROMETRICS", 10.1, .42, 2.65, .25, 11, MUTED)
        text(slide, eyebrow, .55, .92, 12.2, .25, 11, INDIGO, True)
        text(slide, title, .55, 1.25, 12.2, .65 if len(title) < 62 else .95, 30 if len(title) < 62 else 25, NAVY, True)
        text(slide, f'BuildVision Psychrometrics | {result.get("calculation_id", "")[:16]}', .55, 7.06, 10.7, .2, 9, MUTED)
        text(slide, str(len(prs.slides)), 12.3, 7.06, .45, .2, 9, MUTED)
        return slide
    def add_table(slide, rows, widths, y=2.1, height=3.8):
        table = slide.shapes.add_table(len(rows), len(rows[0]), Inches(.55), Inches(y), Inches(12.22), Inches(height)).table
        for index, width in enumerate(widths): table.columns[index].width = Inches(width)
        for ri, row in enumerate(rows):
            for ci, value in enumerate(row):
                cell = table.cell(ri, ci)
                cell.text = _clean(value)
                cell.margin_left = cell.margin_right = Inches(.10)
                cell.margin_top = cell.margin_bottom = Inches(.05)
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE
                cell.fill.solid(); cell.fill.fore_color.rgb = _rgb(NAVY if ri == 0 else WHITE if ri % 2 else "F5F6FA")
                font_size = 12 if ri == 0 else 14
                available_width = widths[ci] * 72 - 14.4
                available_height = table.rows[ri].height.pt - 7.2
                while font_size > 8:
                    style = ParagraphStyle("cell-fit", fontName=_fonts()[1 if ri == 0 else 0],
                                           fontSize=font_size, leading=font_size * 1.2)
                    measured = Paragraph(escape(cell.text).replace("\n", "<br/>"), style)
                    # PowerPoint starts an overlong word on a fresh line before
                    # breaking it, unlike ReportLab's paragraph measurement.
                    extra_line = style.leading if any(pdfmetrics.stringWidth(word, style.fontName, font_size) > available_width
                                                       for word in cell.text.split()) else 0
                    if measured.wrap(available_width, available_height)[1] + extra_line <= available_height:
                        break
                    font_size -= 1
                for paragraph in cell.text_frame.paragraphs:
                    paragraph.font.name = "Arial"; paragraph.font.size = Pt(font_size)
                    paragraph.font.bold = ri == 0
                    paragraph.font.color.rgb = _rgb(WHITE if ri == 0 else NAVY)
        return table
    # The full engineering sheet has its own title and state legend. The slide
    # gives the plot and its numeric axes the available area; editable state
    # properties and the full calculation basis follow on separate slides.
    source_image = Image.open(BytesIO(chart_image))
    geometry = chart_geometry(result)
    scale = source_image.width / CHART_WIDTH
    bounds = (35, geometry["top"] - 26, CHART_WIDTH - 5,
              geometry["top"] + geometry["height"] + 70)
    plot_image = source_image.crop(tuple(round(value * scale) for value in bounds))
    plot_buffer = BytesIO(); plot_image.save(plot_buffer, format="PNG")
    image_w = min(12.55, 6.58 * plot_image.width / plot_image.height)
    image_h = image_w * plot_image.height / plot_image.width
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    slide.background.fill.solid(); slide.background.fill.fore_color.rgb = _rgb(WHITE)
    slide.shapes.add_picture(BytesIO(logo), Inches(.40), Inches(.15), width=Inches(1.45))
    report_title = _plain(result["title"])
    text(slide, report_title, 2.15, .12, 7.85, .42, 16 if len(report_title) <= 62 else 12, NAVY, True)
    text(slide, f'{_num(result["pressure"], 3)} {units["pressure"]} | {units["system"]}', 10.35, .18, 2.55, .28, 10, MUTED)
    slide.shapes.add_picture(BytesIO(plot_buffer.getvalue()), Inches((13.333333 - image_w) / 2),
                             Inches(.57), width=Inches(image_w), height=Inches(image_h))
    text(slide, f'Enthalpy: {units["enthalpy"]} (PsychroLib SI) | Wet bulb: {units["temperature"]} | Specific volume: {units["specific_volume"]}', .40, 7.25, 11.9, .16, 8, MUTED)
    text(slide, "1", 12.6, 7.25, .3, .16, 8, MUTED)
    slide.notes_slide.notes_text_frame.text = "\n".join(_basis(result) + _source_lines(result))
    for diagram in _diagrams(result):
        slide = prs.slides.add_slide(prs.slide_layouts[6])
        slide.background.fill.solid(); slide.background.fill.fore_color.rgb = _rgb(WHITE)
        slide.shapes.add_picture(BytesIO(logo), Inches(.55), Inches(.30), width=Inches(1.7))
        text(slide, "PROCESS EQUATIONS", 9.7, .37, 3.1, .25, 11, INDIGO, True)
        diagram_image = render_png(diagram["svg"], scale=3)
        dw, dh = Image.open(BytesIO(diagram_image)).size
        fit = min(12.23 / dw, 6.12 / dh)
        width, height = dw * fit, dh * fit
        picture = slide.shapes.add_picture(BytesIO(diagram_image),
                                           Inches((13.333333 - width) / 2), Inches(.80 + (6.12 - height) / 2),
                                           width=Inches(width), height=Inches(height))
        picture._element.nvPicPr.cNvPr.set("descr", _clean("\n".join(_diagram_notes(diagram))))
        text(slide, f'BuildVision Psychrometrics | {result.get("calculation_id", "")[:16]}', .55, 7.06, 10.7, .2, 9, MUTED)
        text(slide, str(len(prs.slides)), 12.3, 7.06, .45, .2, 9, MUTED)
        slide.notes_slide.notes_text_frame.text = "\n".join(_diagram_notes(diagram) + _basis(result) + _source_lines(result))
    wide_labels = any(pdfmetrics.stringWidth(word, _fonts()[0], 14) > (3.42 - .2) * 72
                      for state in result["states"] for word in _plain(state["label"]).split())
    state_chunk_size = 3 if wide_labels else 6
    for offset in range(0, len(result["states"]), state_chunk_size):
        states = result["states"][offset:offset + state_chunk_size]
        slide = new_slide("State properties" if len(result["states"]) <= state_chunk_size else f'Air states {offset + 1} to {offset + len(states)}', "STATE PROPERTIES")
        rows = _state_rows(states, units, offset)
        table_height = 3.9 if wide_labels else min(3.9, .72 * len(rows))
        add_table(slide, rows, [3.42, 1.35, 1.35, .9, 2.6, 2.0], height=table_height)
        text(slide, f'Pressure: {_num(result["pressure"], 3)} {units["pressure"]} | Enthalpy reference: PsychroLib SI', .55, 6.35, 12.2, .45, 12, MUTED)
        slide.notes_slide.notes_text_frame.text = "\n".join(_basis(result) + _source_lines(result))
        slide = new_slide("Additional state properties" if len(result["states"]) <= state_chunk_size else f'Additional properties: air states {offset + 1} to {offset + len(states)}', "STATE PROPERTIES")
        rows = _state_rows(states, units, offset, additional=True)
        add_table(slide, rows, [4.7, 2.3, 2.61, 2.61], height=table_height)
        text(slide, "Specific volume basis: dry-air mass | Density basis: moist-air mass", .55, 6.35, 12.2, .45, 12, MUTED)
        slide.notes_slide.notes_text_frame.text = "\n".join(_basis(result) + _source_lines(result))
    segments = result.get("segments", [])
    for segment in segments:
        if not segment.get("wheel"):
            continue
        wheel = segment["wheel"]
        name = "Dry sensible wheel" if wheel["wheel_type"] == "dry" else "Enthalpy recovery wheel"
        slide = new_slide(f'{name}: step {segment["to"]}', "WHEEL AIR STATES AND TRANSFERS")
        add_table(slide, _wheel_state_rows(result, segment), [4.1, 2.03, 2.03, 2.03, 2.03], y=2.05, height=3.9)
        text(slide, _wheel_settings(wheel), .55, 6.08, 12.22, .35, 12, MUTED)
        text(slide, f'Gross core heat ({units["load"]}): {_num(wheel["total_load"])} total | '
                    f'{_num(wheel["sensible_load"])} sensible | {_num(wheel["latent_load"])} latent | '
                    f'Vapor transfer: {_num(wheel["moisture_transfer_rate"])} {units["water_rate"]}',
             .55, 6.48, 12.22, .4, 12, NAVY)
        slide.notes_slide.notes_text_frame.text = "\n".join([
            wheel["basis"],
            "Gross core transfers refer to supply before purge. Core exhaust heat and vapor transfer are equal and opposite. Transferred vapor is not condensate.",
            *_basis(result), *_source_lines(result),
        ])
        if wheel.get("purge_fraction", 0) > 0:
            slide = new_slide(f'Wheel purge and delivered recovery: step {segment["to"]}', "PURGE FLOW AND RECOVERY")
            add_table(slide, _purge_transfer_rows(wheel, units), [3.4, 2.94, 2.94, 2.94], height=2.9)
            text(slide, _purge_caption(wheel, units), .55, 5.2, 12.22, .65, 14, NAVY)
            text(slide, "Purge model: supply-to-exhaust diversion | Additional purge exchange and leakage: excluded",
                 .55, 6.12, 12.22, .55, 13, MUTED)
            slide.notes_slide.notes_text_frame.text = "\n".join([
                wheel["purge_basis"],
                "Process load totals include gross core transfer. Downstream steps use reduced supply dry-air mass flow.",
                *_basis(result), *_source_lines(result),
            ])
    for offset in range(0, len(segments), 6):
        chunk = segments[offset:offset + 6]
        slide = new_slide("Process loads", "PROCESS LOADS")
        rows = _process_rows(chunk, units, result.get("dry_air_mass_flow"))
        add_table(slide, rows, [1.22, 1.8, 1.8, 1.8, 1.9, 1.9, 1.8], height=min(3.8, .72 * len(rows)))
        text(slide, "Heat sign: + added / - removed | Load basis: dry-air mass flow", .55, 6.35, 12.2, .5, 13, MUTED)
        slide.notes_slide.notes_text_frame.text = "\n".join(_basis(result) + _source_lines(result))
    slide = new_slide("Calculation conditions", "CALCULATION DATA")
    rows = _condition_rows(result)
    add_table(slide, rows, [4.1, 8.12], height=.44 * len(rows))
    if not segments:
        text(slide, "Process loads: not applicable", .55, 6.35, 12.2, .45, 12, MUTED)
    slide.notes_slide.notes_text_frame.text = "\n".join(_basis(result) + _source_lines(result))
    buffer = BytesIO(); prs.save(buffer)
    # ZIP serialization timestamps otherwise change even when calculation inputs do not.
    stable = BytesIO()
    with zipfile.ZipFile(buffer) as source, zipfile.ZipFile(stable, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name in sorted(source.namelist()):
            info = zipfile.ZipInfo(name, (2000,1,1,0,0,0)); info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, source.read(name))
    return stable.getvalue()
