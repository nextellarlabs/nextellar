# Deployment Guide: the `deploy` command

The `nextellar deploy` command validates your project and bundles it into a
single gzipped tarball (a "deployment bundle") ready for Nextellar Cloud. This
guide explains how bundling works, what is excluded, how to preview a bundle
without writing anything (`--dry-run`), and the state file that records the
result of each run.

## Prerequisites

Run the command from the root of a **Next.js** project that was scaffolded (or
is compatible) with Nextellar:

- `package.json` must exist and declare a `next` dependency (in `dependencies`
  or `devDependencies`).
- A production build must already exist (the `.next` directory). Run
  `npm run build` first if it is missing — `deploy` refuses to bundle without it.

```bash
# 1. Produce a production build
npm run build

# 2. Create the deployment bundle
npx nextellar deploy
```

## What the command does

1. **Validates the project** — confirms `package.json`, the `next` dependency,
   and the presence of `.next`. If anything is missing it prints a clear error
   and exits non-zero.
2. **Detects contracts** — if a top-level `contracts/` directory exists it is
   reported as `Contracts: detected` in the summary (it is still bundled as
   regular source, not deployed by this command).
3. **Creates the bundle** — writes a gzipped tarball to
   `.nextellar/deploy/<app-name>-<timestamp>.tar.gz`.
4. **Writes the state file** — see [The state file](#the-state-file) below.
5. **Reports bundle size** — compares the bundle size against the threshold and
   warns if it is exceeded.

## Excludes

The bundle is created from the project root but deliberately skips large or
machine-specific paths so the archive stays small and portable:

| Excluded path          | Why                                                                 |
| ---------------------- | ------------------------------------------------------------------- |
| `node_modules`         | Reinstalled on the target environment via the lockfile.             |
| `.git`                 | Version control metadata is not needed for deployment.              |
| `.next/cache`          | Build cache; the compiled output under `.next` is kept.             |
| `.nextellar/deploy`    | Prevents previously created bundles from nesting inside the new one. |

Everything else in the project root (source, `.next` build output, config,
`public/`, `contracts/`, etc.) is included.

## Dry run

Pass `--dry-run` to validate the project and print exactly what *would* be
created, without writing any files:

```bash
npx nextellar deploy --dry-run
```

In dry-run mode:

- The project is still validated (so misconfigurations surface early).
- No `.nextellar/deploy` directory is created.
- The command prints the would-be bundle path and the exclude list, then exits.
- The "Nextellar Cloud is coming soon" note is still shown.

Use this in CI or pre-push checks to confirm a project is deployable without
producing artifacts.

## Bundle size threshold

```bash
npx nextellar deploy --size-threshold 104857600   # 100 MB
npx nextellar deploy --size-threshold 50MB
npx nextellar deploy --size-threshold 50MB --fail-on-size
```

- Default threshold: **50 MB** (`52428800` bytes).
- `--size-threshold` accepts a positive integer byte count or a suffix
  (`50MB`, `1GB`). Zero, negative, and non-integer values are rejected.
- If the resulting bundle is larger than the threshold, `deploy` prints a
  warning and suggests optimizing the build or raising the threshold. The
  bundle is still written.
- Pass `--fail-on-size` to make `deploy` exit non-zero when the bundle
  exceeds the threshold. Use this in CI to gate on bundle size.

## Upload progress

Packing a large bundle (e.g. a project with compiled Soroban `.wasm` contract
output under `contracts/`) can otherwise sit silently for a while. The CLI now
reports live progress while the archive is written:

```
⠋ Packing deployment bundle... 42% (128/305 files, 18.4 MB/43.9 MB)
```

The percentage is based on cumulative bytes packed, pre-scanned once up front
so the total is known before packing starts. This only runs in the CLI's
interactive output — it's not shown in `--dry-run` mode, since no bundle is
created.

Programmatically, `runDeploy` accepts an `onProgress` callback for the same
data if you're calling it directly rather than through the CLI:

```typescript
import { runDeploy, type BundleProgress } from "nextellar/lib/deploy";

await runDeploy({
  cwd: process.cwd(),
  onProgress: (progress: BundleProgress) => {
    console.log(`${progress.filesPacked}/${progress.totalFiles} files`);
  },
});
```

`BundleProgress` fields:

| Field         | Meaning                                                        |
| ------------- | --------------------------------------------------------------- |
| `filesPacked` | Number of files packed into the bundle so far.                |
| `totalFiles`  | Total number of files that will be packed (known up front).   |
| `bytesPacked` | Cumulative uncompressed bytes packed so far.                   |
| `totalBytes`  | Total uncompressed bytes that will be packed (known up front). |
| `lastEntry`   | Path of the entry that was just packed, relative to the project root. |

## The state file

Every successful (non-dry-run) deploy writes a JSON manifest at:

```
.nextellar/deploy/latest-bundle.json
```

It records metadata about the most recent bundle:

```json
{
  "bundlePath": "/path/to/project/.nextellar/deploy/my-app-2026-08-29T12-30-00-000Z.tar.gz",
  "bundleSizeBytes": 18432000,
  "hasContracts": false,
  "createdAt": "2026-08-29T12:30:00.000Z",
  "sha256": "…",
  "fileCount": 128
}
```

| Field             | Meaning                                                        |
| ----------------- | ------------------------------------------------------------- |
| `bundlePath`      | Absolute path to the gzipped tarball that was created.        |
| `bundleSizeBytes` | Size of the bundle in bytes (used by the size report).        |
| `hasContracts`    | `true` when a top-level `contracts/` directory was detected.  |
| `createdAt`       | ISO-8601 timestamp of when the bundle was written.            |
| `sha256`          | SHA-256 checksum of the tarball contents.                     |
| `fileCount`       | Number of files packed into the bundle.                       |

This file is the source of truth for "what was last bundled" and is handy for
tooling, CI artifacts, or a subsequent upload step.

## Notes & limitations

- **Nextellar Cloud upload is not yet available.** After bundling, the command
  prints: _"Nextellar Cloud is coming soon. For now, deploy with Vercel:
  `npx vercel`."_
- The `--token` option is accepted but the authenticated upload flow is not
  implemented yet; the token is acknowledged and the coming-soon note is shown.
- After a successful write, `deploy` keeps the latest 3 tarballs and deletes
  older ones. Run `npx nextellar clean --deploy` to remove `.nextellar/deploy`
  entirely.

## See also

- [Network and Environment Configuration Guide](./network-environment-guide.md)
- [Soroban Contracts Overlay Guide](./soroban-contracts-overlay-guide.md)
