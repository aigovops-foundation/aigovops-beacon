"""The lab's web app is vendored already built in lab-service/web/ — keep it servable.

The app's source was never recovered from the vendor sandbox the lab first ran in; what the repo
holds is the deployed build with a short list of exact text substitutions (lab-service/web/README.md).
A build output cannot be reviewed line by line, so these checks pin what decides whether it works
against THIS server:

  - it is exactly the build we took plus the listed substitutions, and nothing else;
  - every substitution is still in place, the right number of times, with its old text gone;
  - index.html and assets/ agree, because the app reloads the page whenever the script name it
    was loaded from differs from the `bundleHash` the server reads out of index.html.

What this file cannot check is behaviour: a field renamed in routes.ts breaks the app at run
time. After changing a response the app reads, click through the app.

Run from the repo root:

    PYTHONPATH=. python3 -m pytest tests/unit -v
"""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
WEB = REPO / "lab-service" / "web"
SCRIPT = "assets/index-CcqB1Yj-.js"

# sha256 of each shipped file. The stylesheet is the original, byte for byte; index.html and the
# script are the originals with the substitutions below.
PINNED = {
    "index.html": "44d4303ebeb6ba931f5f0fb1c85ce936c13d34eba57a39bf4fd906af9981bc35",
    SCRIPT: "b0cca2962037c5a0f4d901c7adf97c6e2949ba50df948f80f76185f9572f8f5c",
    "assets/index-D5Wcq-fU.css": "bbbeed115904e3bf2c9e297fb73954b53dd654a517ec1df47e3da8232b9142c1",
}

# (name, places, text in the original build, text here). Each exists because the build was made
# for the sandbox's server and this repo's server answers differently.
PATCHES = [
    # The sandbox served the API under /port/5000; our host serves it at the root.
    ('api-prefix', 2,
     '"port/5000".startsWith("__")?"":"port/5000"',
     '"__PORT_5000__".startsWith("__")?"":"__PORT_5000__"'),
    # A bundle from this server has a `digest`, not a `merkleRoot`.
    ('bundle-toast', 1,
     'description:`Merkle ${x.bundle.merkleRoot.slice(0,12)}…`',
     'description:`Digest ${x.bundle.digest.slice(0,19)}…`'),
    # Same, in the My evidence list.
    ('bundle-row', 1,
     'children:["root: ",x.merkleRoot.slice(0,32),"…"]',
     'children:["digest: ",x.digest.slice(0,39),"…"]'),
    # Same, in the Lab 100 bundle card.
    ('bundle-card', 1,
     'children:["root: ",t.merkleRoot.slice(0,32),"…"]',
     'children:["digest: ",t.digest.slice(0,39),"…"]'),
    # The copy said Merkle-rooted; this server signs a manifest and stores its SHA-256 digest.
    ('bundle-copy-card', 1,
     'into a Merkle-rooted, Ed25519-signed envelope',
     'into an Ed25519-signed envelope with a SHA-256 digest'),
    # Same, in the My evidence heading.
    ('bundle-copy-list', 1,
     '"Merkle-rooted, Ed25519-signed evidence packs."',
     '"Ed25519-signed evidence packs, each with a SHA-256 digest."'),
    # Verification answers with `ok`, not `valid` (receipts and bundles).
    ('verify-ok', 2,
     'f[x.id]&&(f[x.id].valid?',
     'f[x.id]&&(f[x.id].ok?'),
    # The receipt count is the length of `payload.receipts`.
    ('verify-count', 1,
     'f[x.id].receiptCount',
     'f[x.id].payload.receipts.length'),
    # The per-item table has no Tier or Status column: `findings` does not carry them.
    ('checklist-head', 1,
     'd.jsx("th",{className:"py-1",children:"Item"}),d.jsx("th",{children:"Tier"}),d.jsx("th",{children:"Status"}),d.jsx("th",{children:"Failed rules"})',
     'd.jsx("th",{className:"py-1",children:"Item"}),d.jsx("th",{children:"Failed rules"})'),
    # Checklist results carry `findings` (one per failed item and rule), not `items`; rows are grouped from them.
    ('checklist-rows', 1,
     't.items.map(l=>d.jsxs("tr",{className:"border-t",children:[d.jsx("td",{className:"py-1",children:l.itemName}),d.jsx("td",{children:d.jsx(Uu,{tier:l.riskTier})}),d.jsx("td",{children:l.status}),d.jsx("td",{children:',
     'Object.values((t.findings||[]).reduce((a,f)=>((a[f.itemId]||(a[f.itemId]={itemId:f.itemId,itemName:f.itemName,failedRules:[]})).failedRules.push(f.ruleId),a),{})).map(l=>d.jsxs("tr",{className:"border-t",children:[d.jsx("td",{className:"py-1",children:l.itemName}),d.jsx("td",{children:'),
    # Invite tokens are base64url, not hex, so the prefill must accept the whole alphabet.
    ('magic-link-token', 1,
     'window.location.hash.match(/[?&]t=([a-f0-9]+)/i)',
     'window.location.hash.match(/[?&]t=([A-Za-z0-9_-]+)/)'),
]

# Names the original read that this server never sends. Any of them left in the bundle is a
# crash or a wrong label waiting for the right click.
GONE = ["port/5000", "merkleRoot", "receiptCount", "t.items.map", "Merkle"]


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture(scope="module")
def script() -> str:
    return (WEB / SCRIPT).read_text(encoding="utf-8")


def test_shipped_files_are_the_pinned_build() -> None:
    """Nothing in web/ changed without this file changing too."""
    for rel, want in PINNED.items():
        path = WEB / rel
        assert path.exists(), f"missing: lab-service/web/{rel}"
        assert _sha256(path) == want, (
            f"lab-service/web/{rel} is not the pinned build.\n"
            "If the app was deliberately changed, update PINNED, PATCHES and web/README.md together."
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
    assert scripts == [SCRIPT] and len(styles) == 1, (scripts, styles)
    for rel in scripts + styles:
        assert (WEB / rel).exists(), f"index.html points at a file that is not there: {rel}"


@pytest.mark.parametrize("name,places,old,new", PATCHES, ids=[p[0] for p in PATCHES])
def test_substitution_is_in_place(script: str, name: str, places: int, old: str, new: str) -> None:
    """Each listed change is present the stated number of times, and its original text is gone."""
    assert script.count(new) == places, f"{name}: expected {places} of the new text, found {script.count(new)}"
    assert old not in script, f"{name}: the original text is back"


@pytest.mark.parametrize("name", GONE)
def test_nothing_reads_what_this_server_never_sends(script: str, name: str) -> None:
    assert name not in script, f"the bundle still contains {name!r}"


def test_page_can_be_zoomed() -> None:
    """The original viewport tag blocked pinch-zoom."""
    html = (WEB / "index.html").read_text(encoding="utf-8")
    assert "maximum-scale" not in html and "user-scalable" not in html


def test_nothing_shipped_points_at_the_sandbox_host() -> None:
    """No file a browser receives may send it back to the retired vendor sandbox."""
    for rel in PINNED:
        text = (WEB / rel).read_text(encoding="utf-8")
        assert "pplx.app" not in text, f"lab-service/web/{rel} references the retired sandbox host"
