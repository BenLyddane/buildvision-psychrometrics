"""Public discovery routes and privacy controls for shared calculation URLs."""

from html.parser import HTMLParser
from io import BytesIO
import json
from pathlib import Path
from urllib.parse import urlparse
import xml.etree.ElementTree as ET

from fastapi.testclient import TestClient
from PIL import Image
import pytest

from app import app
from psychro.response_security import CONTENT_SECURITY_POLICY


ORIGIN = "https://buildvisionpsychrometrics.com"
ROOT = Path(__file__).resolve().parents[1]


class PageHead(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.meta = {}
        self.links = {}
        self.anchors = []
        self.schemas = []
        self.in_schema = False
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta":
            self.meta[attrs.get("name", attrs.get("property"))] = attrs.get("content")
        elif tag == "link":
            self.links[attrs.get("rel")] = attrs.get("href")
        elif tag == "a":
            self.anchors.append(attrs.get("href"))
        elif tag == "script":
            self.in_schema = attrs.get("type") == "application/ld+json"

    def handle_endtag(self, tag):
        if tag == "script":
            self.in_schema = False

    def handle_data(self, data):
        if self.in_schema:
            self.schemas.append(json.loads(data))


def test_sitemap_pages_resolve_with_consistent_canonical_and_sharing_metadata():
    client = TestClient(app)
    sitemap = client.get("/sitemap.xml")
    assert sitemap.status_code == 200
    assert "xml" in sitemap.headers["content-type"]
    urls = [node.text for node in ET.fromstring(sitemap.content).iter("{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]
    assert set(urls) == {ORIGIN + path for path in ("/", "/privacy", "/terms")}
    descriptions = []
    for url in urls:
        response = client.get(urlparse(url).path)
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/html")
        page = PageHead(response.text)
        assert page.links["canonical"] == url == page.meta["og:url"]
        assert page.meta["robots"] == "index, follow, max-image-preview:large"
        assert page.meta["description"] == page.meta["og:description"] == page.meta["twitter:description"]
        assert page.meta["og:title"] == page.meta["twitter:title"]
        assert page.meta["twitter:card"] == "summary_large_image"
        assert page.meta["og:image"] == page.meta["twitter:image"]
        assert page.meta["og:image:alt"] == page.meta["twitter:image:alt"]
        descriptions.append(page.meta["description"])
        assert "/privacy" in page.anchors and "/terms" in page.anchors
        asset = client.get(urlparse(page.meta["og:image"]).path)
        assert asset.status_code == 200
        assert Image.open(BytesIO(asset.content)).size == (int(page.meta["og:image:width"]), int(page.meta["og:image:height"]))
        icon = client.get(page.links["apple-touch-icon"])
        assert icon.status_code == 200
        assert Image.open(BytesIO(icon.content)).size == (180, 180)
    assert len(set(descriptions)) == len(urls)


def test_structured_data_and_crawler_discovery():
    client = TestClient(app)
    page = PageHead(client.get("/").text)
    graph = page.schemas[0]["@graph"]
    calculator = next(node for node in graph if node["@type"] == "WebApplication")
    assert calculator["url"] == ORIGIN + "/"
    assert calculator["isAccessibleForFree"] is True
    robots = client.get("/robots.txt")
    assert robots.status_code == 200
    assert "text/plain" in robots.headers["content-type"]
    assert f"Sitemap: {ORIGIN}/sitemap.xml" in robots.text
    # Crawlers must be allowed to read chart responses to see their noindex rule.
    assert "Disallow: /charts" not in robots.text


@pytest.mark.parametrize("path", ["/chart.html", "/charts/invalid", "/charts/invalid.png", "/charts/invalid.pdf"])
def test_chart_pages_and_exports_are_excluded_from_search_even_on_errors(path):
    response = TestClient(app).get(path)
    assert response.headers["x-robots-tag"] == "noindex, nofollow, noarchive"
    assert response.headers["referrer-policy"] == "no-referrer"
    if path == "/chart.html":
        assert PageHead(response.text).meta["robots"] == "noindex, nofollow, noarchive"


def test_valid_shared_chart_keeps_legal_links_and_noindex():
    client = TestClient(app)
    result = client.post("/api/calculate", json={"states": [{"dry_bulb": 25, "relative_humidity": 50}]}).json()
    response = client.get(result["interactive_chart_url"])
    assert response.status_code == 200
    page = PageHead(response.text)
    assert page.meta["robots"] == response.headers["x-robots-tag"] == "noindex, nofollow, noarchive"
    assert "/privacy" in page.anchors and "/terms" in page.anchors


def test_vercel_static_routes_preserve_security_and_noindex():
    config = json.loads((ROOT / "vercel.json").read_text())
    # Vercel serves public/ from the CDN, outside the Python function bundle.
    # Clean legal URLs must resolve to those deployed assets at the edge.
    rewrites = {rule["source"]: rule["destination"] for rule in config["rewrites"]}
    client = TestClient(app)
    for path in ("/privacy", "/terms"):
        assert rewrites[path] == f"{path}.html"
        assert client.get(rewrites[path]).content == client.get(path).content
    rules = {rule["source"]: {header["key"]: header["value"] for header in rule["headers"]} for rule in config["headers"]}
    for path in ("/privacy", "/privacy.html", "/terms", "/terms.html"):
        assert rules[path]["Content-Security-Policy"] == CONTENT_SECURITY_POLICY
    for path in ("/charts/(.*)", "/chart.html"):
        assert rules[path]["X-Robots-Tag"] == "noindex, nofollow, noarchive"
