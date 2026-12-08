"""Public visual exports preserve the solved process and selected display units."""
from io import BytesIO
from pathlib import Path
import re
from xml.etree import ElementTree

from fastapi.testclient import TestClient
from PIL import Image
import pytest

from app import app
from psychro.equation_calculators import CALCULATORS, calculate_equation
from psychro.presets import get_preset
from psychro.service import png_geometry, render_png


CATALOG = {item['id']: item for item in CALCULATORS}


@pytest.mark.parametrize('page', ['public/index.html', 'public/chart.html', 'templates/chart.html'])
def test_chart_help_dependencies_load_before_methodology(page):
    root = Path(__file__).resolve().parents[1]
    sources = re.findall(r'<script\b[^>]*src="([^"?]+)', (root / page).read_text())
    assert sources.index('/equation-format.js') < sources.index('/methodology.js')
    assert sources.index('/equation-results.js') < sources.index('/methodology.js')
    for source in sources:
        if source.startswith('/'):
            assert (root / 'public' / source.lstrip('/')).is_file()


def request_for(calculator, **extra):
    return {'calculator_id': calculator,
            'inputs': {field['key']: field['default'] for field in CATALOG[calculator]['inputs']}, **extra}


@pytest.mark.parametrize('calculator', ['dry-wheel', 'enthalpy-wheel', 'sensible-treatment',
    'specified-cooling-coil', 'direct-evaporative-cooling', 'isothermal-humidification',
    'adiabatic-air-mixing', 'state-heat-loads', 'actual-cfm-heat-loads'])
def test_process_equations_return_equipment_and_exportable_equations(calculator):
    result = calculate_equation(request_for(calculator))
    assert len(result['process_diagrams']) == 1
    diagram = result['process_diagrams'][0]
    assert diagram['streams'] and diagram['equations']
    for equation in diagram['equations']:
        assert equation['formula'] and equation['substitution']
    ElementTree.fromstring(result['process_diagram_svg'])
    assert '\u2014' not in result['process_diagram_svg']


def test_diagram_unit_choice_does_not_change_calculation():
    native = calculate_equation(request_for('enthalpy-wheel', diagram_units='SI'))
    ip = calculate_equation(request_for('enthalpy-wheel', diagram_units='IP'))
    assert native['results'] == ip['results']
    assert '°F' in ip['process_diagram_svg']
    assert 'Btu/h' in ip['process_diagram_svg']
    assert '°C' in native['process_diagram_svg']
    assert native['process_diagrams'][0]['streams'] != ip['process_diagrams'][0]['streams']


def test_wheel_efficiency_updates_both_outlets_and_equations():
    request = request_for('enthalpy-wheel')
    full = calculate_equation(request)
    request['inputs'].update(sensible_effectiveness=0, latent_effectiveness=0)
    zero = calculate_equation(request)
    rows = {row['key']: row['value'] for row in zero['results']}
    assert rows['total_load'] == pytest.approx(0, abs=1e-7)
    assert rows['moisture_transfer_rate'] == pytest.approx(0, abs=1e-7)
    assert zero['process_diagram_svg'] != full['process_diagram_svg']
    assert len(zero['process_diagrams'][0]['streams']) == 4


def test_process_export_links_resolve_and_match_calculated_visual():
    preset = get_preset('enthalpy_wheel', 'IP')
    client = TestClient(app)
    response = client.post('/api/simulate', json=preset['request'])
    assert response.status_code == 200
    result = response.json()
    svg = client.get(result['process_diagram_url'])
    assert svg.status_code == 200
    assert svg.text == result['process_diagram_svg']
    assert svg.headers['content-type'].startswith('image/svg+xml')
    png = client.get(result['process_diagram_png_url'].replace('scale=3', 'scale=1'))
    assert png.status_code == 200
    assert Image.open(BytesIO(png.content)).format == 'PNG'


def test_equation_export_uses_same_validated_request_and_unit_system():
    payload = request_for('dry-wheel', diagram_units='IP')
    client = TestClient(app)
    calculated = client.post('/api/equations/calculate', json=payload).json()
    svg = client.post('/api/equations/export?format=svg', json=payload)
    assert svg.status_code == 200
    assert svg.text == calculated['process_diagram_svg']
    png = client.post('/api/equations/export?format=png&scale=1', json=payload)
    assert png.status_code == 200
    assert Image.open(BytesIO(png.content)).format == 'PNG'
    assert client.post('/api/equations/export?scale=4', json=payload).status_code == 422
    payload['inputs']['sensible_effectiveness'] = 2
    assert client.post('/api/equations/export', json=payload).status_code == 422


def test_tall_process_raster_has_bounded_geometry():
    svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1120" height="10000" viewBox="0 0 1120 10000"><rect width="1120" height="10000" fill="white"/></svg>'
    zoom, width, height = png_geometry(svg, 3)
    assert zoom < 3
    assert width * height < 24_020_000
    assert Image.open(BytesIO(render_png(svg, 3))).size == (width, height)
