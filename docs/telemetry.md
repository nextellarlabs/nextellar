# Nextellar Telemetry

Nextellar telemetry is anonymous, minimal, and opt-in.

## Consent Model

- Telemetry is disabled by default until explicitly enabled.
- On first run, Nextellar shows a transparency notice:
  - `Nextellar collects anonymous usage data (CLI version, OS, template selection, package manager) to improve the tool.`
  - `You can disable telemetry at any time using nextellar telemetry disable, --no-telemetry, or NEXTELLAR_TELEMETRY_DISABLED=1`
  - `Learn more: docs/telemetry.md or https://nextellar.dev/telemetry`
- Users can manage preferences with:
  - `nextellar telemetry status`
  - `nextellar telemetry enable`
  - `nextellar telemetry disable`

Preferences are stored in `~/.nextellar/config.json`.

## Disable Controls

- Per invocation: `--no-telemetry`
- Environment override: `NEXTELLAR_TELEMETRY_DISABLED=1|true|yes|on` (case-insensitive)
- Persistent opt-out: `nextellar telemetry disable`

## Custom Endpoint Override

By default, events are sent to `https://nextellar.dev/api/telemetry`. Set `NEXTELLAR_TELEMETRY_ENDPOINT` to send them to a different URL, for example a local collector during development.

The override is validated before anything is sent:

- `https://` URLs are accepted.
- `http://` URLs are accepted only when the host is exactly `localhost` or `127.0.0.1`.
- Everything else is rejected, including `http://` URLs to any other host (such as `http://example.com` or `http://localhost.example.com`), IPv6 loopback (`http://[::1]`), other schemes, and values that are not valid URLs.

When an override is rejected, the event is skipped: nothing is sent, and Nextellar does not fall back to the default endpoint. With `--verbose` (or `--debug`), a single warning is printed per run; the rejected value is not echoed, since it may contain credentials. An empty value is treated as unset.

## Data Collected

Only this payload is sent for scaffold events:

```json
{
  "event": "scaffold",
  "anonymousId": "random-uuid",
  "properties": {
    "template": "default",
    "language": "typescript",
    "network": "testnet",
    "wallets": ["freighter", "albedo"],
    "packageManager": "npm",
    "withContracts": false,
    "skipInstall": false,
    "success": true,
    "cliVersion": "1.0.4",
    "nodeVersion": "20.10.0",
    "os": "darwin"
  }
}
```

Not collected:

- project name
- file paths
- environment variables
- API keys
- user identity

## Data Retention and Deletion

- Telemetry events are retained for 90 days from the time they are received, then permanently deleted.
- Data is stored solely to compute aggregate usage trends (e.g. template popularity, package manager share); it is never sold or shared with third parties.
- Because events carry only a random `anonymousId` and no user identity, individual deletion requests cannot be matched to a specific person. To stop all future collection, disable telemetry with `nextellar telemetry disable`, `--no-telemetry`, or `NEXTELLAR_TELEMETRY_DISABLED=1`.
- Anyone with residual concerns about previously submitted data can contact the maintainers at the address listed on https://nextellar.dev/telemetry to request early deletion of events tied to a specific `anonymousId`.

## Local Audit Log

- `nextellar add` and `nextellar upgrade` append a local, JSON-Lines audit entry to `.nextellar/audit.log` inside the project for every action that actually changes files (timestamp, feature/template, files added/changed, and — for upgrades — the backup directory).
- This log stays on disk in the project; it is never sent to Nextellar's servers and is unrelated to the scaffold telemetry payload described above.
- It shares the same opt-out switch as telemetry: when telemetry is disabled (the default, or via `nextellar telemetry disable`, `--no-telemetry`, or `NEXTELLAR_TELEMETRY_DISABLED=1`), no audit log entries are written. Enable telemetry (`nextellar telemetry enable`) to start recording the local audit trail.

## Reliability and Performance

- Telemetry is non-blocking and fire-and-forget.
- Request timeout is 3 seconds.
- The wait at exit is bounded: before the CLI exits it waits for in-flight telemetry requests for at most 3 seconds. When requests finish sooner, the wait ends immediately and its timer is cleared, so a successful command does not idle for the full 3 seconds.
- Failures are silent and never block scaffolding.
- Offline execution is supported (no errors surfaced to users).
