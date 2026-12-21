# web/ — the lab's web app, vendored already built

This folder is the Beacon Lab's own web app: the sign-in page, the demo launch, the trainee lab
(`/#/lab`) and the admin console that [`docs/USING_LIVE_LAB.md`](../../docs/USING_LIVE_LAB.md)
describes. `script/build.ts` copies it to the root of `dist/public`, and `server/static.ts`
serves it at `/`.

## Why it is a built bundle and not source

The app's source lived only in the vendor sandbox the lab first ran in, and was not recovered
when the service was rebuilt in 2026-08. What survived is the deployed build. These three files
are that build, taken from the Foundation's private export of the sandbox
(`aigovops-foundation/perplexity-artifacts-foundation`,
`app/2026-05-23-aigovops-beacon-lab-8e301e3b`, exported 2026-11-16) and checked on 2026-12-20 to
be byte-identical to what the old address `aigovops-beacon-lab.pplx.app` still served.

| File | sha256 of the original |
|---|---|
| `index.html` | `fd9beae869867377…` (unchanged here) |
| `assets/index-CcqB1Yj-.js` | `1ef6d1bd3fcecaa3…` (one change here, below) |
| `assets/index-D5Wcq-fU.css` | `bbbeed115904e3bf…` (unchanged here) |

## The one change

The sandbox served the API under `/port/5000`, and its deploy step wrote that prefix into the
bundle in two places:

```js
"port/5000".startsWith("__") ? "" : "port/5000"
```

Here both are put back to the form the app was built with, which resolves to no prefix, so the
app calls `/api/...` on whatever host serves it:

```js
"__PORT_5000__".startsWith("__") ? "" : "__PORT_5000__"
```

Nothing else in the bundle is edited. `tests/unit/test_lab_web_client.py` fails if the prefix
comes back or if `index.html` and the files in `assets/` stop matching.

## Rules for changing it

- **Do not rename the files in `assets/`.** The app reads its own hash from the script name and
  compares it with `bundleHash` from `/api/status`; the server reads the same hash from the
  `index.html` it serves. If the two ever differ, every open tab reloads, and keeps reloading.
  That is also why this app must be served by this service and not from a second place.
- **Do not hand-edit the bundle** beyond the change above. A real change to the app means
  rewriting it from source; when that happens, replace this folder with the new build output.
- The page loads its fonts from Google Fonts and nothing else from outside this host.
