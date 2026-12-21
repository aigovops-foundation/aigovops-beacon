import { build as esbuild } from "esbuild";
import { rm, readFile, mkdir, cp, access } from "node:fs/promises";

// server deps to bundle to reduce openat(2) syscalls
// which helps cold start times
const allowlist = [
  "@google/generative-ai",
  "axios",
  "cors",
  "date-fns",
  "drizzle-orm",
  "drizzle-zod",
  "express",
  "express-rate-limit",
  "express-session",
  "jsonwebtoken",
  "memorystore",
  "multer",
  "nanoid",
  "nodemailer",
  "openai",
  "passport",
  "passport-local",
  "stripe",
  "uuid",
  "ws",
  "xlsx",
  "zod",
  "zod-validation-error",
];

async function buildAll() {
  await rm("dist", { recursive: true, force: true });

  // No client build: the UI is edge/components/, copied into dist/public below. The scaffold's
  // `viteBuild()` call was removed because `vite` is not a dependency of this service and never
  // was — `npm run build` failed on the import before it reached esbuild.

  console.log("building server...");
  const pkg = JSON.parse(await readFile("package.json", "utf-8"));
  const allDeps = [
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
  ];
  const externals = allDeps.filter((dep) => !allowlist.includes(dep));

  await esbuild({
    entryPoints: ["server/index.ts"],
    platform: "node",
    bundle: true,
    format: "cjs",
    outfile: "dist/index.cjs",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    minify: true,
    external: externals,
    logLevel: "info",
  });

  // Copy the v2 edge web-components into the static dist tree so the
  // existing Express static handler serves them at /components/*.js.
  // This is what lets aigovops-foundation.github.io load:
  //   <script src="https://<lab>/components/beacon-lab-bridge.js">
  // without any extra route logic on the server.
  // edge/vendor rides along as /vendor/*.js: beacon-lab.js resolves tweetnacl at
  // `new URL("../vendor/nacl-fast.min.js", import.meta.url)`, so a backend-served component
  // needs the library beside it or receipts verify as INVALID.
  // Only a *missing* source directory is skippable; a failed copy must fail the build, or the
  // image ships without its verifier and every receipt reads INVALID.
  for (const dir of ["components", "vendor"]) {
    const present = await access(`edge/${dir}`).then(() => true, () => false);
    if (!present) {
      console.log(`no edge/${dir} directory — skipping ${dir} copy`);
      continue;
    }
    await mkdir(`dist/public/${dir}`, { recursive: true });
    await cp(`edge/${dir}`, `dist/public/${dir}`, { recursive: true });
    console.log(`copied edge/${dir} -> dist/public/${dir}`);
  }

  // Copy the lab's web app (web/) to the ROOT of the static tree, so Express serves it at `/`
  // and /api/status reports its bundle hash (routes.ts reads dist/public/index.html).
  // web/ is the built client, vendored — see web/README.md for why there is no source to build.
  // Same rule as above: a missing web/ is skippable (the service then runs API-only), a failed
  // copy is not.
  const hasWeb = await access("web/index.html").then(() => true, () => false);
  if (!hasWeb) {
    console.log("no web/index.html — skipping web app copy (API-only build)");
  } else {
    await cp("web", "dist/public", {
      recursive: true,
      // The README explains the folder to maintainers; it is not part of the site.
      filter: (src) => !src.endsWith("README.md"),
    });
    console.log("copied web -> dist/public");
  }
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
