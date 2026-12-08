"""Reports retain complete state data, small results and process flow bases."""
from io import BytesIO

from pptx import Presentation
from pypdf import PdfReader
import pytest

from psychro.engine import CalculationRequest, ProcessRequest
from psychro.exports import _num, render_report, render_slides
from psychro.service import execute


def _table_text(deck):
    return '\n'.join(cell.text for slide in deck.slides for shape in slide.shapes if shape.has_table
                     for row in shape.table.rows for cell in row.cells)


@pytest.mark.parametrize('units', ['SI', 'IP'])
def test_reports_show_all_eight_properties_and_keep_tables_inside_slides(units):
    result = execute('states', CalculationRequest(units=units, states=[{
        'label': 'Conditioned room', 'dry_bulb': 24 if units == 'SI' else 75.2, 'relative_humidity': 50,
    }]))
    pdf = '\n'.join(page.extract_text() for page in PdfReader(BytesIO(render_report(result))).pages)
    deck = Presentation(BytesIO(render_slides(result)))
    for text in (pdf, _table_text(deck)):
        for label in ('Dry bulb', 'Wet bulb', 'Dew point', 'RH', 'Humidity ratio', 'Enthalpy', 'Specific volume', 'Moist-air density'):
            assert label in text
        for key, places in (('dew_point', 2), ('specific_volume', 4), ('density', 4)):
            assert f"{result['states'][0][key]:,.{places}f}" in text
        assert result['units']['specific_volume'] in text
        assert result['units']['density'] in text
    for slide in deck.slides:
        for shape in slide.shapes:
            assert shape.left >= 0 and shape.top >= 0
            assert shape.left + shape.width <= deck.slide_width
            assert shape.top + shape.height <= deck.slide_height


def test_tiny_flows_and_humidification_rates_survive_pdf_and_pptx():
    result = execute('process', ProcessRequest(initial={'dry_bulb': 25, 'relative_humidity': 30},
        dry_air_mass_flow=1e-9, steps=[{'kind': 'humidification', 'delta_humidity_ratio': .001}]))
    pdf = '\n'.join(page.extract_text() for page in PdfReader(BytesIO(render_report(result))).pages)
    deck = Presentation(BytesIO(render_slides(result)))
    segment = result['segments'][0]
    for text in (pdf, _table_text(deck)):
        assert 'Water added' in text and 'Dry-air flow' in text
        assert _num(segment['water_added_rate']) in text
        assert _num(segment['total_load']) in text
        assert _num(result['dry_air_mass_flow']) in text
    for value in (segment['water_added_rate'], segment['total_load'], result['dry_air_mass_flow']):
        assert float(_num(value)) > 0


def test_report_number_format_preserves_nonzero_values_and_signed_zero():
    for value in (1e-12, -.0004, 1e10):
        assert float(_num(value).replace(',', '')) == pytest.approx(value, rel=.005)
    assert _num(-0.0) == '0.00'
    assert _num(None) == 'Not supplied'
    assert _num(.0736842, 4) == '0.0737'
    assert _num(.841976, 4) == '0.8420'
    assert _num(101.325, 3) == '101.325'


def test_twelve_maximum_length_wide_labels_get_room_without_losing_state_data():
    states = [{'label': f'{index:02d} ' + 'W' * 61, 'dry_bulb': 10 + index, 'relative_humidity': 40}
              for index in range(12)]
    result = execute('states', CalculationRequest(states=states))
    deck = Presentation(BytesIO(render_slides(result)))
    state_tables = [shape.table for slide in deck.slides for shape in slide.shapes
                    if shape.has_table and shape.table.cell(0, 0).text == 'Air state']
    assert len(state_tables) == 8
    assert all(len(table.rows) <= 4 for table in state_tables)
    for state in states:
        assert _table_text(deck).count(state['label']) == 2
    for table in state_tables:
        assert table.rows[1].height.inches >= .9
        assert table.cell(1, 0).text_frame.paragraphs[0].font.size.pt >= 10
