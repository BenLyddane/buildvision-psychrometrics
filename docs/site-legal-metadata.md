# Public legal pages and search metadata

Added December 7, 2026. The footer links to `/privacy` and `/terms` beside Contact Us and BuildVision.io. FastAPI serves both routes; the corresponding HTML assets also work directly. They contain canonical links to the clean production URLs. The mobile workspace allows scrolling to the footer instead of hiding it; its four links use two columns on small screens.

The privacy text describes the implementation in this repository: server-side deterministic calculations, inputs encoded in public chart URLs, optional MCP aggregate usage reporting, redacted failure diagnostics in Vercel runtime logs and a private 14-day archive, 90-day daily usage retention, longer-lived report delivery markers, Vercel hosting, Upstash usage storage, Resend internal reports, and Google Fonts requests. Hosting logs and correspondence have separate retention. No account or advertising cookies are required. Provider dashboard settings were not audited. The terms describe the public calculator and documented API/MCP use, engineering responsibility, and existing open-source licenses. They do not select a new governing jurisdiction or replace agreements for other BuildVision products.

The public pages include distinct titles and descriptions, production canonical URLs, Open Graph and Twitter cards, SVG/PNG favicons, and an Apple touch icon. The homepage includes Organization, WebSite, and WebApplication structured data. `public/sitemap.xml` includes only the homepage and the two legal pages. `public/robots.txt` declares the sitemap and limits API/MCP crawling.

Shared chart HTML includes `noindex, nofollow, noarchive`. The same X-Robots-Tag is supplied on `/charts/*` responses, including exports and errors, by application middleware and Vercel headers. Chart paths remain crawlable so search engines can read the noindex directive. This is an indexing request, not access control: anyone with a shared chart URL can still retrieve its inputs and outputs.

The canonical production origin is `https://buildvisionpsychrometrics.com`. If the site domain changes, update the page metadata, sitemap, robots declaration, structured data, and social asset generator together. `PUBLIC_BASE_URL` continues to configure generated calculation URLs independently. Run `.venv/bin/python scripts/build_site_assets.py` to regenerate the PNG social card and icons.

## Validation

Passed: `.venv/bin/pytest -q tests/test_site_metadata.py tests/test_response_security.py tests/test_api.py` (22 tests) and `node --test tests/test_mobile_workspace.cjs` (3 tests). Checks cover live application routes, sitemap/canonical consistency, distinct descriptions, social image and icon dimensions, shared calculation navigation and indexing headers, and CDN header parity. Browser checks passed for both legal pages at 1440, 390, and 320 pixels and the homepage footer navigation with JavaScript enabled. `git diff --check` passed. An independent scoped review found no blockers.

## Release handoff

Editing is finished. No blockers remain for this scope. No commit, push, or deployment was performed by this chat. Other in-progress edits in the shared checkout were preserved.

Files added: `public/privacy.html`, `public/terms.html`, `public/legal.css`, `public/robots.txt`, `public/sitemap.xml`, `public/social-preview.png`, `public/apple-touch-icon.png`, `public/favicon-32.png`, `scripts/build_site_assets.py`, `tests/test_site_metadata.py`, and this document.

Existing files updated within this scope: `app.py` (two legal routes), `public/index.html` (metadata, accessible heading, footer, mobile CSS version), `public/chart.html` and `templates/chart.html` (description, indexing controls, icons, footer), `public/mobile-workspace.css` (reachable mobile footer), `psychro/response_security.py` (chart indexing headers), and `vercel.json` (matching CDN headers).

## References

- [Google Search indexing controls](https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag)
- [Open Graph metadata](https://ogp.me/)
- [Google Fonts privacy](https://developers.google.com/fonts/faq/privacy)
- [FTC privacy and security guidance](https://www.ftc.gov/business-guidance/privacy-security)
- [BuildVision company information](https://www.buildvision.io/llm-info)

These documents are implementation-grounded site terms and disclosures, not a jurisdiction-specific legal compliance certification.
