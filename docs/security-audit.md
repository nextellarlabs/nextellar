# Security Audit & Dependency Management

## Overview

Nextellar uses automated CI/CD workflows to continuously audit dependencies and enforce security policies. This document explains how our security processes work and how to contribute securely.

## Automated Security Scanning

### CI Workflows

Five GitHub Actions workflows and configurations handle security:

#### 1. **Dependency Audit** (`.github/workflows/audit.yml`)

**When it runs:**
- On pushes to `main` and `develop` touching root `package.json` / `package-lock.json`, `src/templates/**/package.json` / `src/templates/**/package-lock.json`, or `.github/workflows/audit.yml`
- On pull requests to `main` and `develop` touching root `package.json` / `package-lock.json` or `src/templates/**/package.json` / `src/templates/**/package-lock.json`
- Daily at 2 AM UTC
- Manual trigger via workflow dispatch

**What it does:**
- Runs `npm audit --omit=dev` across the root package and every template manifest in `src/templates/` (`node scripts/audit-all-packages.mjs`)
- Checks transitive production dependencies and license compliance
- Comments on PRs with total and per-package vulnerability counts
- Uploads JSON reports as artifacts
- Enforces severity gates (see below)

**Severity Gates:**

| Severity | Action | Builds |
|----------|--------|--------|
| **Critical** | ❌ Block merge | Fail |
| **High** | ❌ Block merge | Fail |
| **Moderate** | ⚠️ Allow merge, 30-day remediation | Warn |
| **Low** | ℹ️ Log for tracking | Pass |

#### 2. **CodeQL Analysis** (`.github/workflows/codeql.yml`)

**When it runs:**
- On pushes and pull requests to `main` and `develop` touching `bin/**`, `src/**`, `scripts/**`, `package.json`, `package-lock.json`, `tsconfig*.json`, `eslint.config.mjs`, or `.github/workflows/codeql.yml`
- Weekly on Monday at 3 AM UTC
- Manual trigger via workflow dispatch

**What it does:**
- Runs `npm ci` and `npm run build` (without `continue-on-error`) so broken builds fail fast
- Runs GitHub CodeQL (`security-and-quality`) on source-only PRs as well as dependency changes

#### 3. **Dependency Updates** (`.github/workflows/dependencies.yml`)

**When it runs:**
- On pull requests with dependency changes
- Validates updates work correctly
- Adds comments with guidelines
- Auto-merges security-related updates from Dependabot

#### 4. **Dependabot Configuration** (`.github/dependabot.yml`)

**Automated updates for:**
- NPM dependencies (weekly, Monday 3 AM UTC)
- GitHub Actions (weekly, Monday 4 AM UTC)
- Dev dependencies grouped separately
- Security updates merged automatically
- Manual review required for feature updates

#### 5. **Secret Scanning** (`.github/workflows/secret-scanning.yml`)

**When it runs:** every push to `main` and every pull request.

**What it does:** runs [TruffleHog](https://github.com/trufflesecurity/trufflehog) with `--only-verified` (so it only flags secrets it has actively confirmed are live, keeping false positives low) and `--fail` (blocks the check on any verified finding). On a PR it scans only the PR's own commits, not the repo's full history. See [SECURITY.md](../SECURITY.md#secret-scanning) for the full remediation steps if it fails.

## Scaffolded App Security Headers

Every generated app template (`default`, `defi`, `minimal`, `js-template`, `js-defi`, `js-minimal`) ships a `next.config` with a `headers()` function setting a Content-Security-Policy and related security headers by default, so a project scaffolded with `nextellar` doesn't start with no security headers at all.

**Headers set:** `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera/microphone/geolocation denied).

**Policy trade-offs**

| Directive | Choice | Why | Cost |
|-----------|--------|-----|------|
| `script-src` | `'self' 'unsafe-inline'` | Next.js injects small inline hydration/bootstrap scripts that aren't compatible with a strict nonce-less CSP out of the box | Weakens XSS protection somewhat — a nonce-based CSP (Next.js docs: middleware + `nonce`) is strictly better but requires per-project wiring, so it's left as a documented upgrade path rather than the default |
| `connect-src` | Explicit Horizon/Soroban mainnet + testnet URLs, explicit `relay.walletconnect.com`/`relay.walletconnect.org` (https and wss), plus a broader `wss:` | The app needs to reach Stellar RPC endpoints, and the WalletConnect adapter (`@creit.tech/stellar-wallets-kit` → `@walletconnect/core`) opens a websocket to one of these two relay origins to carry signing requests (#1261); an unlisted origin is silently blocked by the browser | Additional origins must be configured before building (see below) |
| `img-src` | `'self' data: blob: https:` | Wallet icons come from many different wallet providers' own CDNs, and `@creit.tech/stellar-wallets-kit` renders some icons as data URIs | Broader than a tight allowlist — acceptable since images can't execute script, unlike `script-src` |
| `frame-src` | `'self'`, `https://connect.ledger.com`, plus configured anchors | Allows SEP-24 interactive flows and the Ledger connect-kit iframe (#1262) | Only trust anchors that may embed content in your app |
| `frame-ancestors` | `'none'` | Blocks the app from being iframed elsewhere (clickjacking protection) | Breaks intentionally-embedded use cases; change to a specific allowlist if you need to embed the app |

These are conservative production-safe defaults, not a hardened maximum-security policy — projects with stricter requirements (e.g. no inline scripts at all) should adopt a nonce-based CSP after scaffolding.

### Anchors and custom networks

All six configs use `src/templates/security-headers.cjs`. The CLI copies it
beside the generated app's Next.js config, including for the full templates.
Set these values in the app's `.env.local` or deployment build environment:

```dotenv
CSP_ANCHOR_ORIGINS=https://anchor.example,https://api.anchor.example,https://kyc.example
NEXT_PUBLIC_HORIZON_URL=https://horizon.example
NEXT_PUBLIC_SOROBAN_URL=https://rpc.example/soroban
CSP_NETWORK_ORIGINS=https://other-horizon.example,https://other-rpc.example:8443
```

- List each trusted origin for SEP-1 discovery (`/.well-known/stellar.toml`),
  anchor APIs and SEP-24 interactive frames, including any redirect destinations.
  Each anchor gets both `connect-src` and `frame-src`. With an empty list,
  frames are limited to the app's own origin.
- Horizon and Soroban URLs add connection permissions only. For networks
  added in the browser, list the origins of their `horizonUrl` and `sorobanUrl`
  in `CSP_NETWORK_ORIGINS`. Browser settings cannot change a delivered header.
- Use comma-separated HTTP(S) URLs, preferably HTTPS. Only scheme, host and
  port are retained. Paths do not restrict access. Invalid entries, wildcards
  and URLs containing credentials are ignored. Keep secrets out of public URLs.
- Restart development or rebuild and redeploy production after changes.
  Next.js resolves `headers()` at build time for production.

## Running Audits Locally

### Quick Audit

```bash
# Check for moderate and higher severity issues
npm run audit

# See output as JSON
npm run audit:strict
```

### Fix Vulnerabilities

```bash
# Automatically fix fixable vulnerabilities
npm audit fix

# Review changes before committing
git diff package.json
```

### Detailed Analysis

```bash
# Generate full audit report
npm audit --json > audit-report.json

# View report
cat audit-report.json | jq '.vulnerabilities'
```

## Security Policy

See [SECURITY.md](../SECURITY.md) for complete policy details including:

- Severity level definitions
- Remediation timelines
- Incident response procedures
- License approval process
- Responsible disclosure

### Key Policies

1. **Zero tolerance for critical vulnerabilities**
   - Must be fixed within 24 hours
   - Blocks all merges
   - Automatic issue creation

2. **High severity within 7 days**
   - Blocks merges
   - Requires immediate triage

3. **Moderate severity within 30 days**
   - Allows merge with warning
   - Tracked in issues with due dates

4. **Low severity ongoing**
   - Monitored in quarterly reviews
   - Fixed during regular maintenance

## Common Scenarios

### "npm audit found 5 vulnerabilities"

1. **Check severity:**
   ```bash
   npm audit | grep "severity"
   ```

2. **If critical/high:**
   - Stop work on feature branch
   - Create emergency fix branch
   - Run `npm audit fix`
   - Test thoroughly
   - Create PR with label `security`
   - Fast-track to main

3. **If moderate/low:**
   - Continue feature work
   - Include audit fix in next scheduled update
   - Include in PR with other changes

### Dependabot PR opened

1. **Review the PR:**
   - Check changelog for breaking changes
   - Look for deprecations
   - Verify tests still pass (CI does this)

2. **Security update?**
   - Auto-merged (usually within 24h)
   - Monitor merge status

3. **Feature/minor update?**
   - Review carefully
   - Test locally if major version bump
   - Approve and merge manually

### "Build failed: Critical vulnerability detected"

1. **Review the alert:**
   - Check GitHub Security tab
   - Find details in `.github/workflows/audit.yml`

2. **Assess impact:**
   - Does it affect production code?
   - Is there a patch available?

3. **Fix immediately:**
   ```bash
   npm audit fix
   npm test
   git commit -am "security: fix critical vulnerability"
   git push
   ```

4. **If no patch exists:**
   - File issue on upstream package
   - Consider alternative dependency
   - Document exception in SECURITY.md

## Adding New Dependencies

### Before installing:

1. **Check reputation:**
   ```bash
   npm view <package> | grep -E "downloads|maintainers|github"
   ```

2. **Check for vulnerabilities:**
   ```bash
   npm audit --package=<package>
   ```

3. **Review maintenance status:**
   - Recent commits
   - Active issues
   - License type

### After installing:

1. **Run audit:**
   ```bash
   npm audit
   ```

2. **Commit to git:**
   ```bash
   git add package.json package-lock.json
   git commit -m "deps: add <package> for <reason>"
   ```

3. **Create PR with description:**
   - Why this package?
   - How will it be used?
   - Any security considerations?

## CodeQL Analysis

Static code analysis runs in its own workflow (`.github/workflows/codeql.yml`) whenever source paths (`bin/**`, `src/**`, `scripts/**`), TypeScript/ESLint build configs, or dependency manifests change on `main`/`develop` pushes and pull requests (plus weekly scheduled scans and `workflow_dispatch`) to find:
- SQL injection vulnerabilities
- Cross-site scripting (XSS)
- Sensitive data leaks
- Unsafe deserialization
- And more

The CodeQL workflow executes `npm run build` without `continue-on-error` so broken builds cannot silently produce incomplete static-analysis results.

**Results visible at:** Settings > Code security > Code scanning

## Dashboard & Visibility

### GitHub Security Tab

View all security findings:
- Dependabot alerts
- Code scanning results
- Secret scanning
- Security advisories

**Access:** Repository > Security

### Audit Artifacts

Full audit reports retained for 30 days:
- JSON format with full vulnerability details
- Available in workflow run artifacts
- Useful for compliance/auditing

## Escalation & Incidents

### Security issue found?

1. **Email:** security@nextellar.dev
2. **Include:**
   - Description
   - Reproduction steps
   - Impact assessment
3. **Response:** Within 24 hours
4. **Process:** Coordinated disclosure

## Best Practices

1. **Keep Node.js updated**
   ```bash
   nvm install 20  # Use LTS
   nvm use 20
   ```

2. **Review dependency tree**
   ```bash
   npm ls | grep vulnerable
   ```

3. **Lock file discipline**
   - Commit `package-lock.json`
   - Use `npm ci` in CI (not `npm install`)
   - Review lock file changes in PRs

4. **Minimal dependencies**
   - Only add what you need
   - Consider bundled alternatives
   - Remove unused packages regularly

5. **Test after updates**
   ```bash
   npm test
   npm run build
   npm run lint
   ```

## Troubleshooting

### Audit times out

```bash
# Increase timeout
npm audit --fetch-timeout 60000
```

### False positive vulnerability

1. **Verify it's a false positive:**
   - Check if we use the vulnerable code path
   - Check upstream issue tracker

2. **Document exception:**
   - Add to `.npmrc` or audit comments
   - Create GitHub issue with justification
   - Include review date

3. **Example `.npmrc`:**
   ```ini
   audit-level=moderate
   # CVE-2024-XXXXX: False positive - vulnerability not in our usage
   ```

### Persistent dependency conflicts

1. **Check why conflict exists:**
   ```bash
   npm ls <package>
   ```

2. **Options:**
   - Update to compatible version
   - Use peer dependency override
   - Switch packages

## Further Reading

- [SECURITY.md](../SECURITY.md) - Security policy details
- [npm audit documentation](https://docs.npmjs.com/auditing-package-contents-for-security-vulnerabilities)
- [GitHub Dependabot docs](https://docs.github.com/en/code-security/dependabot)
- [OWASP Dependency-Check](https://owasp.org/www-project-dependency-check/)
- [NPM Security Best Practices](https://docs.npmjs.com/security/)

## Questions?

- Check existing issues: GitHub > Security > Alerts
- Review SECURITY.md for policy details
- Contact: security@nextellar.dev
