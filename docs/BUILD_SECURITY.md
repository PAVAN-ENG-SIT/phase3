# Build Security & Lifecycle Script Policy

## `--ignore-scripts` by Default
`apps/build/script.js` runs package installation (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`, or `npm install` fallback) with `--ignore-scripts`.

- **Why:** Untrusted repositories can define malicious `preinstall`, `install`, or `postinstall` hooks that execute arbitrary code during `npm ci` inside the build container.
- **Trade-off:** Legitimate packages that compile or download native binaries at install time (such as `esbuild`) will fail during `npm run build` unless their postinstall script runs.
- **Mitigation (`SCRIPT_ALLOWLIST`):** `script.js` maintains an explicit `SCRIPT_ALLOWLIST` (currently `esbuild`). After `--ignore-scripts` install completes, only allowlisted packages present in `package.json` are rebuilt (`npm rebuild <pkg>`), and any skipped root lifecycle scripts are logged to the build stream.

## Timeouts
- Overall container timeout: `BUILD_TIMEOUT_SECONDS` (default `900s` in `apps/build/main.sh`).
- Per-step timeouts: `INSTALL_TIMEOUT_SECONDS` (default `300s`) and `BUILD_STEP_TIMEOUT_SECONDS` (default `600s`). If a step times out, `script.js` emits `Deployment failed: <step> timed out after <N>s`.
