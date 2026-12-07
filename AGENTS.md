# Cog / cogmem — mechanical repo facts

- Bun 1.3.11, TypeScript ESM. Root package: `cogmem` 5.0.0, two bins:
  `cog` (`dist/bin/cog.js`) and `cogmem` (`dist/bin/cogmem.js`).
- Install: `bun install --frozen-lockfile`. Shell: `cd shell && bun install --frozen-lockfile`.
- Build: `bun run build` (`scripts/build.mjs`). `dist/` is not tracked; build
  before running anything that reads `dist/`. `npm pack` ships `dist/`.
- Typecheck: `bun run typecheck`. Shell: `cd shell && bun run typecheck`.
- Root suite: `TMPDIR="$PWD/.cogmem/tmp" bun test __tests__`. The SQLite
  `VACUUM` paths need a writable temp dir; without it they fail
  `SQLITE_CANTOPEN`. `.cogmem/` is gitignored.
- Shell suite: `cd shell && bun test test`.
- Full local gate: `bun run prepublishOnly` (typecheck → build → root suite →
  `leak:check` → shell typecheck/suite → `reachability` → `budget-check` →
  `npm pack --dry-run`). CI adds `budget-check`, `reachability` and
  `lint:test-timing` before that gate, installs the shell's own lockfile, and
  re-runs `leak:check` after both suites (`.github/workflows/ci.yml`).
- New tests that need a temp dir use `makeTempDir()` from
  `__tests__/helpers/tmp.ts`. `__tests__/helpers/preload.ts` sweeps
  `cogmem-run-*` directories.
- Before a suite, `df -h .`; if under 2 GB free, remove `.cogmem/tmp` first.
- CI uses Node 24.12.0 and Bun 1.3.11; `bun.lock` is frozen.
