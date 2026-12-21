"""The lab's web app is vendored already built in lab-service/web/ — keep it servable.

The app's source was never recovered from the vendor sandbox the lab first ran in; what the repo
holds is the deployed build (see lab-service/web/README.md). A build output cannot be reviewed
line by line, so these checks pin the few things that decide whether it works on our own host:

  - it is exactly the build we took, plus the one documented change;
  - it calls the API with no path prefix (the sandbox's "/port/5000" would 404 every call);
  - index.html and assets/ agree, because the app reloads the page whenever the script name it
    was loaded from differs from the `bundleHash` the server reads out of index.html.

Run from the repo root:

    PYTHONPATH=. python3 -m pytest tests/unit -v
"""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
WEB = REPO / "lab-service" / "web"

# sha256 of each shipped file. index.html and the stylesheet are the originals, byte for byte.
# The script is the original with the API prefix put back to its unbuilt form (two places).
PINNED = {
    "index.html": "fd9beae86986737798f71957951c921ae60e7de55dc4ea8b165b50bc058f576f",
    "assets/index-CcqB1Yj-.js": "0701b985559579003bfea195e0c0d2f16abde379460dd28ffb7eaa58c1c2d43a",
    "assets/index-D5Wcq-fU.css": "bbbeed115904e3bf2c9e297fb73954b53dd654a517ec1df47e3da8232b9142c1",
}

SANDBOX_PREFIX = "port/5000"
UNBUILT_PREFIX = '"__PORT_5000__".startsWith("__")?"":"__PORT_5000__"'


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_shipped_files_are_the_pinned_build() -> None:
    """Nothing in web/ changed without this file changing too."""
    for rel, want in PINNED.items():
        path = WEB / rel
        assert path.exists(), f"missing: lab-service/web/{rel}"
        assert _sha256(path) == want, (
            f"lab-service/web/{rel} is not the pinned build.\n"
            "If the app was deliberately replaced, update PINNED and web/README.md together."
        )


def test_web_folder_holds_nothing_else() -> None:
    """A stray file here is published at the lab's root by the next build."""
    found = {p.relative_to(WEB).as_posix() for p in WEB.rglob("*") if p.is_file()}
    assert found == set(PINNED) | {"README.md"}, f"unexpected files in lab-service/web/: {sorted(found)}"


def test_page_and_assets_agree() -> None:
    """index.html loads exactly the script and stylesheet that are in assets/."""
    html = (WEB / "index.html").read_text(encoding="utf-8")
    scripts = re.findall(r'src="\./(assets/index-[A-Za-z0-9_-]+\.js)"', html)
    styles = re.findall(r'href="\./(assets/index-[A-Za-z0-9_-]+\.css)"', html)
    assert len(scripts) == 1 and len(styles) == 1, (scripts, styles)
    for rel in scripts + styles:
        assert (WEB / rel).exists(), f"index.html points at a file that is not there: {rel}"


def test_app_calls_the_api_without_the_sandbox_prefix() -> None:
    """The sandbox routed the API under /port/5000. Our host serves it at the root."""
    script = (WEB / "assets" / "index-CcqB1Yj-.js").read_text(encoding="utf-8")
    assert SANDBOX_PREFIX not in script, (
        "the bundle still prefixes API calls with the sandbox's /port/5000 — every call would 404"
    )
    assert script.count(UNBUILT_PREFIX) == 2, "expected the two API-prefix sites in their unbuilt form"


def test_nothing_shipped_points_at_the_sandbox_host() -> None:
    """No file a browser receives may send it back to the retired vendor sandbox."""
    for rel in PINNED:
        text = (WEB / rel).read_text(encoding="utf-8")
        assert "pplx.app" not in text, f"lab-service/web/{rel} references the retired sandbox host"
