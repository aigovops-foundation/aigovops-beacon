# web/ — the lab's web app, vendored already built

This folder is the Beacon Lab's own web app: the sign-in page, the demo launch, the trainee lab
(`/#/lab`) and the admin console that [`docs/USING_LIVE_LAB.md`](../../docs/USING_LIVE_LAB.md)
describes. `script/build.ts` copies it to the root of `dist/public`, and `server/static.ts`
serves it at `/`.

## Why it is a built bundle and not source

The app's source lived only in the vendor sandbox the lab first ran in, and was not recovered
when the service was rebuilt in 2026-08. What survived is the deployed build. These files start
from that build, taken from the Foundation's private export of the sandbox
(`aigovops-foundation/perplexity-artifacts-foundation`,
`app/2026-05-23-aigovops-beacon-lab-8e301e3b`, exported 2026-11-16) and checked on 2026-12-20 to
be byte-identical to what the old address `aigovops-beacon-lab.pplx.app` still served.

| File | sha256 of the original | Here |
|---|---|---|
| `index.html` | `fd9beae869867377…` | one change (below) |
| `assets/index-CcqB1Yj-.js` | `1ef6d1bd3fcecaa3…` | the changes listed below |
| `assets/index-D5Wcq-fU.css` | `bbbeed115904e3bf…` | unchanged |

## What was changed, and why

The build was made for the sandbox's server. The server in this repo was rebuilt with different
response shapes, so the untouched build signs in and runs Lab 100's first two steps, then crashes
to a blank page on **Create signed bundle**, on **My evidence** once a bundle exists, and on
**Run Level 200 checklist**. Each change below is an exact text substitution in the bundle. The
old text, the new text and the number of places are in `tests/unit/test_lab_web_client.py`, which
fails if any of them is undone.

| Change | Places | Why |
|---|---|---|
| `api-prefix` | 2 | The sandbox served the API under /port/5000; our host serves it at the root. |
| `bundle-toast` | 1 | A bundle from this server has a `digest`, not a `merkleRoot`. |
| `bundle-row` | 1 | Same, in the My evidence list. |
| `bundle-card` | 1 | Same, in the Lab 100 bundle card. |
| `bundle-copy-card` | 1 | The copy said Merkle-rooted; this server signs a manifest and stores its SHA-256 digest. |
| `bundle-copy-list` | 1 | Same, in the My evidence heading. |
| `verify-ok` | 2 | Verification answers with `ok`, not `valid` (receipts and bundles). |
| `verify-count` | 1 | The receipt count is the length of `payload.receipts`. |
| `checklist-head` | 1 | The per-item table has no Tier or Status column: `findings` does not carry them. |
| `checklist-rows` | 1 | Checklist results carry `findings` (one per failed item and rule), not `items`; rows are grouped from them. |
| `magic-link-token` | 1 | Invite tokens are base64url, not hex, so the prefill must accept the whole alphabet. |

`index.html`: `maximum-scale=1` is removed from the viewport tag so the page can be zoomed.

Nothing else is edited.

## Known gaps

- **After "Reset trainee data", sign in again.** The server's reset deletes every session,
  the admin's own included. The console stays on screen but its next requests are refused.
- **The Level 200 table lists only items that failed a rule.** The server reports failures, not a
  row per item, and without tier or status.
- **The look is the pre-rebrand teal.** There is no source to restyle it from.

## Rules for changing it

- **Do not rename the files in `assets/`.** The app reads its own hash from the script name and
  compares it with `bundleHash` from `/api/status`; the server reads the same hash from the
  `index.html` it serves. If the two ever differ, every open tab reloads, and keeps reloading.
  That is also why this app must be served by this service and not from a second place.
- **Keep changes to exact, listed substitutions.** A build output cannot be reviewed line by
  line. A real change to the app means rewriting it from source; when that happens, replace this
  folder with the new build output.
- **A server response the app reads is a contract.** If `routes.ts` renames a field the app
  uses (see the table), the app breaks at run time, not at build time. Click through the app
  after such a change.
- The page loads its fonts from Google Fonts and nothing else from outside this host.
