"""The 404 answer for unknown URLs: an HTML page for browsers, JSON for everyone else.

The page uses the look of /api/v1/docs (same header, logo, colours) plus the
mascot. Its files come from /api/v1/docs/<name>, which serves these few
page files in every mode (see api_access.PAGE_ASSETS), API_ONLY included.
Container links are relative. The official documentation is hosted separately.
"""

from html import escape

from flask import Response, jsonify, request

from backend.image_converter.config import settings
from backend.image_converter.config.app_config import AppConfig
from backend.image_converter.presentation.web.api_access import API_PREFIX
from backend.image_converter.presentation.web.openapi import DOCS_URL, GITHUB_URL, SITE_URL

NOT_FOUND_MESSAGE = "The requested resource was not found."
API_ONLY_MESSAGE = (
    "This container is API only. The web UI is not served. "
    "The API is at /api/v1, docs at /api/v1/docs."
)


def prefers_html() -> bool:
    """True when the caller ranks text/html above JSON (a browser), not for curl's */*."""
    # JSON first: a tie (*/*, or no Accept at all) stays JSON.
    return request.accept_mimetypes.best_match(["application/json", "text/html"]) == "text/html"


def _instance_status(config: AppConfig) -> str:
    features = config.features
    switches = (
        ("Web UI", not config.public_api.api_only),
        ("Public API", config.public_api.is_enabled),
        ("Storage management", features.is_storage_management_enabled),
        ("Web UI logo", features.is_logo_enabled),
        ("Update checks", features.is_update_check_enabled),
    )
    rows = "".join(
        f'<div><dt>{label}</dt><dd data-enabled="{str(enabled).lower()}">{"On" if enabled else "Off"}</dd></div>'
        for label, enabled in switches
    )
    return f"""<details class="imgc-instance">
      <summary>Instance settings</summary>
      <dl>{rows}</dl>
      <p>Public API access controls requests from other websites and the built-in API docs.</p>
      <nav class="imgc-actions" aria-label="Configuration reference">
        <a class="imgc-link" href="{DOCS_URL}/configuration">Configuration reference</a>
      </nav>
    </details>"""


def _page(config: AppConfig) -> str:
    api = config.public_api
    web_ui = not api.api_only
    base = escape(request.script_root.rstrip("/"), quote=True)
    assets = f"{base}{API_PREFIX}/docs"
    brand_url = f"{base}/" if web_ui else SITE_URL
    actions = []
    if web_ui:
        actions.append(f'<a class="imgc-button" href="{base}/">Go to the start page</a>')
    if api.is_enabled:
        css = "imgc-link" if web_ui else "imgc-button"
        actions.append(f'<a class="{css}" href="{base}{API_PREFIX}/docs">Open the API docs</a>')
    if api.api_only:
        text = "This container is API only, so there is no web UI here. The API docs list every endpoint."
    elif web_ui:
        text = "This page does not exist. Check the link, or start over from the start page."
    else:
        text = "This page does not exist."
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Page not found | imgcompress</title>
  <link rel="icon" href="{assets}/favicon.webp">
  <link rel="stylesheet" href="{assets}/imgcompress-docs.css">
</head>
<body class="imgc-not-found">
  <header class="imgc-header">
    <a class="imgc-brand-link" href="{brand_url}">
      <img class="imgc-logo" src="{assets}/logo.webp" alt="" width="64" height="52">
      <span class="imgc-brand">
        <span class="imgc-name">ImgCompress</span>
        <span class="imgc-tagline">Your self-hosted image toolbox</span>
      </span>
    </a>
  </header>
  <main class="imgc-404">
    <img class="imgc-mascot" src="{assets}/mascot.webp" alt="The imgcompress mascot" width="240" height="240">
    <p class="imgc-code">404</p>
    <h1>Page not found</h1>
    <p>{text}</p>
    <nav class="imgc-actions" aria-label="Help">{"".join(actions)}</nav>
    {_instance_status(config)}
  </main>
  <footer class="imgc-404-footer">
    <nav class="imgc-actions" aria-label="About ImgCompress">
      <a class="imgc-link" href="{DOCS_URL}">ImgCompress documentation</a>
      <a class="imgc-link" href="{GITHUB_URL}">GitHub repository</a>
    </nav>
  </footer>
</body>
</html>
"""


def not_found_response(_error=None):
    """404 for any unknown URL, in the format the caller asked for."""
    config = settings.get()
    if prefers_html():
        return Response(_page(config), status=404, mimetype="text/html")
    is_api_path = request.path.startswith("/api/")
    message = API_ONLY_MESSAGE if config.public_api.api_only and not is_api_path else NOT_FOUND_MESSAGE
    return jsonify({"error": "Not Found", "message": message}), 404
