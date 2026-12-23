# `nextellar doctor --json` output schema

The `--json` flag is intended for CI pipelines. Its output shape is a versioned contract.

```
nextellar doctor --json
```

## Endpoint options

Use `--horizon-url <url>` and `--soroban-url <url>` to override the endpoints
probed by the Horizon and Soroban checks:

```bash
nextellar doctor --horizon-url https://horizon-testnet.stellar.org \
  --soroban-url https://soroban-testnet.stellar.org
```

Each endpoint is resolved independently in this order: its command-line flag,
the matching `horizonUrl` or `sorobanUrl` value in
`.nextellar/config.json`, then the corresponding Stellar testnet endpoint.
Flag and config values must be valid `http://` or `https://` URLs. An invalid
value fails before any checks run: the error on stderr names its source
(for example `--horizon-url` or `horizonUrl in .nextellar/config.json`), no JSON
is printed, and the command exits with code `1`. A config value overridden by
its flag is not validated.

## Top-level fields

| Field | Type | Description |
|---|---|---|
| `schemaVersion` | `number` | Schema version — currently `3`. Increment when the shape changes in a breaking way. |
| `horizonUrl` | `string` | Resolved Horizon endpoint that was probed (from `--horizon-url`, project config, or the testnet default). |
| `sorobanUrl` | `string` | Resolved Soroban RPC endpoint that was probed (from `--soroban-url`, project config, or the testnet default). |
| `checks` | `CheckResult[]` | One entry per diagnostic check. When fixes were applied, these reflect the state *after* the fixes. |
| `fixes` | `FixResult[]` | Remediation attempted by `--fix`. Always present; `[]` when `--fix` was not passed or nothing needed fixing. |
| `passed` | `number` | Number of checks where `ok` is `true`. |
| `failed` | `number` | Number of checks where `ok` is `false`. |
| `requiredFailures` | `number` | Number of checks where both `required` and `!ok` are true. |

**Exit code:** `0` when `requiredFailures === 0`, otherwise `1`.

## `CheckResult` fields

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | ✅ | Machine-readable identifier (e.g. `"node"`, `"git"`). |
| `name` | `string` | ✅ | Human-readable label. |
| `required` | `boolean` | ✅ | Whether this check must pass for the project to function. |
| `ok` | `boolean` | ✅ | `true` if the check passed. |
| `detail` | `string` | optional | Extra context (detected version, error message, etc.). |
| `fix` | `string` | optional | Short remediation hint. |
| `link` | `string` | optional | URL to installation docs or further reading. |

## `FixResult` fields

| Field | Type | Description |
|---|---|---|
| `id` | `string` | The `id` of the failed check the fix targets (matches an entry in `checks`). |
| `command` | `string` | The fix command that was attempted (e.g. `"npm install -g yarn"`). |
| `success` | `boolean` | `true` if the command exited successfully, `false` if it failed or timed out. |
| `stderr` | `string` | Trimmed stderr summary, truncated to 500 characters (ending in `…`). On failure with no stderr, the error message is used. May be empty. |

## `--fix` with `--json`

`nextellar doctor --json --fix` applies the same *safe* fixes as interactive
`--fix` (optional checks that have a fix command; required checks are never
auto-fixed). Because `--json` is non-interactive and stdout must remain a
single JSON document, it does **not** prompt: passing `--fix` is treated as
consent for fixes inside the project. Global installs (`npm install -g`,
`cargo install`, `rustup target add`) change the machine, so they are never run
in JSON mode: they are reported with `success: false` and a `stderr` that says
they were skipped. Fixes run sequentially; a failing fix does not stop the rest and is
reported with `success: false`. If at least one fix succeeded, all checks are
re-run so `checks`, `passed`, `failed` and `requiredFailures` reflect the
post-fix state. The exit code is still derived only from `requiredFailures`,
so a failed optional fix does not change it.

```json
{
  "fixes": [
    {
      "id": "yarn",
      "command": "npm install -g yarn",
      "success": false,
      "stderr": "Skipped: global installs need confirmation. Run the command yourself, or use --fix without --json."
    }
  ]
}
```

Without `--json`, `--fix` behaves exactly as before (interactive prompt and
human-readable output).

## `soroban-compat` check

When a `contracts/` directory exists, the `soroban-compat` check compares the
installed `stellar` CLI version with the project's `soroban-sdk` version
(resolved from `contracts/Cargo.lock`, falling back to `Cargo.toml`) and fails
if their major versions differ. The failing entry carries the remediation in
`fix`. It is optional (`required: false`) and reports `ok: true` with an
explanatory `detail` when there is nothing to compare (no `contracts/`
directory, no `soroban-sdk` dependency, CLI missing, or an unparseable version).

## Project checks

Most checks probe the toolchain or the network. The `stellar-toml` check
reads the project in the current directory instead: when
`public/.well-known/stellar.toml` exists it fails (optional — never a
required failure) while any `REPLACE_WITH_...` placeholder from the
scaffolded template is still unfilled, and passes as not-applicable when
the file is absent. See [stellar.toml](./stellar-toml.md).
## Example output

```json
{
  "schemaVersion": 3,
  "horizonUrl": "https://horizon-testnet.stellar.org",
  "sorobanUrl": "https://soroban-testnet.stellar.org",
  "checks": [
    {
      "id": "node",
      "name": "Node.js",
      "required": true,
      "ok": true,
      "detail": "v20.11.0 (>= 20.0.0 required)",
      "fix": "Install Node.js >= 20: https://nodejs.org/",
      "link": "https://nodejs.org/"
    }
  ],
  "fixes": [],
  "passed": 1,
  "failed": 0,
  "requiredFailures": 0
}
```

## CI usage

```bash
nextellar doctor --json | jq '.requiredFailures == 0'
```

Or rely on the exit code directly:

```bash
nextellar doctor --json
# exits 0 on success, 1 if any required check failed
```

## Versioning

Consumers should guard on `schemaVersion`. A bump indicates a breaking change (field removed or renamed). New optional fields may be added at any schema version without a bump.

### Schema history

- **v3** — adds the always-present `fixes` array reporting `--fix` results (#1373). The version was bumped deliberately so consumers can detect that `fixes` is available.
- **v2** — adds the resolved `horizonUrl` and `sorobanUrl` top-level fields (#668).

## Tests backing this contract

Two test files guard this contract from opposite directions:

- `tests/doctor-json.test.ts` — a **shape** test. It runs `doctor --json` against
  whatever toolchain happens to be on the machine running the test and asserts
  the *structure* holds: exact top-level key set, exact `CheckResult` key set,
  correct field types, and the derived-field invariants (`passed + failed ===
  checks.length`, `requiredFailures` matches the check data).
- `tests/doctor-json-golden.test.ts` — a **golden** test. It stubs every
  environment-dependent check (subprocess version checks, free RAM, network
  reachability) via `setCommandRunnerForTest` / `setFreeMemoryProviderForTest`
  and a mocked `fetch` to produce a fully deterministic, healthy-toolchain
  run, then diffs the resulting JSON byte-for-byte against the checked-in
  fixture at `tests/__fixtures__/doctor-json-v3.golden.json`.

The shape test alone can't catch every regression — e.g. a `detail` string's
wording changing, or a field's value format shifting — without breaking on
every developer's differently-configured machine. The golden test closes that
gap: because the toolchain is fully mocked, the output is identical on any
machine and in CI, so any change to the JSON body (not just its shape) makes
the golden test fail until the fixture is deliberately updated. That forced,
explicit update is what prevents this documented contract from drifting out
from under CI consumers silently.

To intentionally update the fixture after a deliberate change to `runDoctor`'s
JSON output, update `src/lib/doctor.ts` and this doc together, then run:

```bash
UPDATE_DOCTOR_GOLDEN=1 npx jest tests/doctor-json-golden.test.ts
```

and review the resulting diff to `tests/__fixtures__/doctor-json-v3.golden.json`
before committing it. If the change is breaking (a field renamed or removed),
bump `DOCTOR_JSON_SCHEMA_VERSION` per the versioning policy above.

## See also

- [Troubleshooting Guide (Doctor-driven)](./troubleshooting.md)
- [Network and Environment Configuration Guide](./network-environment-guide.md)
