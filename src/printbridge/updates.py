"""Look for a newer PrintBridge release on GitHub, once a day."""

from __future__ import annotations

import asyncio
import logging
import re

import httpx

from . import __version__

log = logging.getLogger("printbridge.updates")

RELEASES = "https://github.com/doodersrage/printbridge/releases/"
API = "https://api.github.com/repos/doodersrage/printbridge/releases/latest"
FIRST_CHECK = 60
INTERVAL = 86400


def parse(version: str) -> tuple[int, ...] | None:
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", version.strip())
    return tuple(int(n) for n in m.groups()) if m else None


class UpdateChecker:
    def __init__(self, enabled):
        self.enabled = enabled  # () -> bool, read before every check
        self.latest: str | None = None

    def info(self) -> dict:
        current, latest = parse(__version__), parse(self.latest or "")
        newer = bool(self.enabled() and current and latest and latest > current)
        return {"version": __version__, "latest": self.latest if newer else None,
                "url": f"{RELEASES}tag/v{self.latest}" if newer else None}

    async def check(self, transport: httpx.AsyncBaseTransport | None = None) -> None:
        async with httpx.AsyncClient(timeout=15, transport=transport, headers={"User-Agent": "PrintBridge"}) as c:
            r = await c.get(API)
            r.raise_for_status()
            tag = str(r.json().get("tag_name", ""))
        if parse(tag):
            self.latest = tag.strip().removeprefix("v")

    async def run(self) -> None:
        await asyncio.sleep(FIRST_CHECK)
        while True:
            if self.enabled():
                try:
                    await self.check()
                except (httpx.HTTPError, ValueError, AttributeError) as e:
                    log.info("Update check failed: %s", e)
            await asyncio.sleep(INTERVAL)
