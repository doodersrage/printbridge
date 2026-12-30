"""Serve the HTML pages so that a browser never mixes them with scripts from another version.

Script and style addresses carry a hash of all of them, so an update changes the
address and a copy the browser kept from before is not used.
"""

from __future__ import annotations

import hashlib
import re
from functools import cache
from pathlib import Path

from fastapi.responses import HTMLResponse

STATIC_DIR = Path(__file__).parent / "static"
_ASSET_RE = re.compile(r'((?:src|href)=")((?:js/)?[\w-]+\.(?:js|css))(")')


@cache
def _render(name: str) -> str:
    files = sorted([*STATIC_DIR.glob("*.js"), *STATIC_DIR.glob("*.css"), *STATIC_DIR.glob("js/*.js")])
    digest = hashlib.sha256(b"".join(f.read_bytes() for f in files)).hexdigest()[:10]
    return _ASSET_RE.sub(rf"\g<1>\g<2>?v={digest}\g<3>", (STATIC_DIR / name).read_text(encoding="utf-8"))


def page(name: str) -> HTMLResponse:
    return HTMLResponse(_render(name))
