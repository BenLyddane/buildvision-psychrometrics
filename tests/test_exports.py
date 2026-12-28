from io import BytesIO
from zipfile import ZipFile

from PIL import Image
from pptx import Presentation
from pypdf import PdfReader
import pytest

from psychro.engine import CalculationRequest, ProcessRequest, MixingRequest
from psychro.service import execute, png_geometry, render_png
from psychro.exports import render_report, render_slides


@pytest.fixture(scope='module')
def process():
    return execute('process', ProcessRequest(
        initial={'label':'Outdoor air', 'dry_bulb':35, 'relative_humidity':50},
        steps=[{'kind':'cooling_coil','target_dry_bulb':13,'relative_humidity':95,'label':'Coil leaving'},
               {'kind':'sensible','target_dry_bulb':22,'label':'Supply air'}],
        dry_air_mass_flow=1.2, title='Cooling and reheat'))


def test_capped_process_png_dimensions_match_the_rendered_header():
    result = execute('process', ProcessRequest(
        initial={'dry_bulb': 18, 'relative_humidity': 50},
        steps=[{'kind': 'sensible', 'target_dry_bulb': t} for t in (20, 21, 22, 23)]))
    svg = result['process_diagram_svg']
    zoom, width, height = png_geometry(svg, 3)
    assert zoom < 3
    with Image.open(BytesIO(render_png(svg, 3))) as png:
        assert png.size == (width, height)


def test_pdf_has_branding_properties_loads_and_traceable_basis(process):
    payload = render_report(process)
    reader = PdfReader(BytesIO(payload))
    assert len(reader.pages) == 3 + len(process['process_diagrams'])
    assert float(reader.pages[0].mediabox.width) > 1100
    assert float(reader.pages[1].mediabox.width) < 850
    texts = [page.extract_text() for page in reader.pages]
    assert all('BuildVision Psychrometrics' in text for text in texts)
    text = '\n'.join(texts)
    for expected in ['Outdoor air', 'Coil leaving', 'Supply air', '17.77', 'g/kg dry air', '-54.42', 'kW', 'PsychroLib', process['calculation_id']]:
        assert expected in text
    assert payload == render_report(process)


def test_slides_have_editable_tables_full_basis_and_high_resolution_chart(process):
    payload = render_slides(process)
    deck = Presentation(BytesIO(payload))
    assert len(deck.slides) == 5 + len(process['process_diagrams'])
    table_text = '\n'.join(cell.text for slide in deck.slides for shape in slide.shapes if shape.has_table for row in shape.table.rows for cell in row.cells)
    assert 'Outdoor air' in table_text and '-54.42' in table_text
    assert 'g/kg dry air' in table_text
    assert all(any(shape.shape_type == 13 for shape in slide.shapes) for slide in deck.slides)
    notes = '\n'.join(slide.notes_slide.notes_text_frame.text for slide in deck.slides)
    assert process['calculation_id'] in notes and 'condensate liquid enthalpy is excluded' in notes
    with ZipFile(BytesIO(payload)) as archive:
        pictures = [Image.open(BytesIO(archive.read(path))) for path in archive.namelist() if path.startswith('ppt/media/')]
        assert any(image.width >= 3840 for image in pictures)
        assert all(info.date_time == (2000,1,1,0,0,0) for info in archive.infolist())
    assert payload == render_slides(process)


def test_twelve_long_labels_survive_pdf_and_slide_pagination():
    states = [{'label':f'Equipment state {i+1}: café Δ temperature and humidity calculation',
               'dry_bulb':10 + i*2, 'relative_humidity':40} for i in range(12)]
    result = execute('states', CalculationRequest(states=states, dry_air_mass_flow=1,
        title='Long title for an unusually detailed and very specific engineering report in a building design study'))
    pdf = PdfReader(BytesIO(render_report(result)))
    diagram_count = len(result['process_diagrams'])
    assert len(pdf.pages) == 5 + diagram_count
    assert 'Air state' in pdf.pages[2 + diagram_count].extract_text()
    assert all(len(page.extract_text()) > 200 for page in pdf.pages[1 + diagram_count:])
    extracted = ' '.join(' '.join(page.extract_text().split()) for page in pdf.pages)
    for i in range(12): assert f'Equipment state {i+1}:' in extracted
    assert 'café Δ' in extracted
    deck = Presentation(BytesIO(render_slides(result)))
    assert len(deck.slides) == 8 + diagram_count
    table_text = '\n'.join(cell.text for slide in deck.slides for shape in slide.shapes if shape.has_table for row in shape.table.rows for cell in row.cells)
    for state in states: assert state['label'] in table_text


def test_no_heat_load_is_invented_for_single_state_or_mixing():
    state = execute('states',CalculationRequest(states=[{'label':'Room','dry_bulb':24,'relative_humidity':50}]))
    report = '\n'.join(page.extract_text() for page in PdfReader(BytesIO(render_report(state))).pages)
    assert 'Process loads: not applicable' in report
    mixture = execute('mixing',MixingRequest(stream_a={'dry_bulb':35,'relative_humidity':40},stream_b={'dry_bulb':24,'relative_humidity':50},fraction_a=.3))
    text = '\n'.join(page.extract_text() for page in PdfReader(BytesIO(render_report(mixture))).pages)
    assert 'Process loads: not applicable' in text
    assert '30.0%' in text and '70.0%' in text
    for result in (state, mixture):
        deck = Presentation(BytesIO(render_slides(result)))
        slide_text = '\n'.join(shape.text for slide in deck.slides for shape in slide.shapes if shape.has_text_frame)
        assert 'Process loads: not applicable' in slide_text
        conditions = deck.slides[-1]
        values = '\n'.join(cell.text for shape in conditions.shapes if shape.has_table for row in shape.table.rows for cell in row.cells)
        assert 'Not supplied' in values
        if result is mixture:
            assert '30.0% / 70.0%' in values
