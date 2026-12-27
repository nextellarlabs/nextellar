# Contributing to Nextellar

Thanks for helping build Nextellar! This guide takes a newcomer from
`git clone` to a green test suite and a merged pull request using **only**
this document.

If you are new, start at **[Repo Map](#repo-map)** and **[The Dev Loop](#the-dev-loop)**.

---

## Repo Map

Nextellar is a monorepo. The CLI (`bin/`, `src/lib/`) scaffolds runnable
Next.js + Stellar apps from the templates under `src/templates/`.

| Path | What lives here |
| --- | --- |
| `bin/` | CLI entrypoints and generators (`nextellar.ts`, `generate-soroban-bindings.ts`). |
| `src/lib/` | Shared library code used by the CLI (scaffolding, validation, telemetry). |
| `src/mocks/` | Mock Horizon / wallet / SDK servers and handlers used by the test suite. |
| `src/templates/` | Scaffolded-app templates: `default`, `defi`, `js-template`, `js-defi`, `minimal`, `auth`. Each has its own `src/components`, `src/hooks`, and `.storybook`. |
| `tests/` | Jest tests, unit (`*.test.ts`), component (`*.test.tsx`), smoke, and `e2e/`. |
| `docs/` | Documentation markdown (telemetry, bundle budgets, component reference, audits). |
| `.github/` | CI workflows, the path-based labeler config, and Dependabot config. |
| `backend/`, `routes-d/` | Optional backend services shipped alongside some templates. |
| `scripts/` | Build/analysis helpers (bundle analysis, pack-size guard, pack verification). |

> Rule of thumb: change **template** behavior in `src/templates/<name>/...`,
> change **CLI** behavior in `bin/` + `src/lib/`, and put **tests** next to
> the code they cover under `tests/`.

---

## The Dev Loop

After forking and cloning your fork:

```bash
# 1. Install dependencies (also wires up the Husky pre-commit hook)
npm install

# 2. Build the CLI / library
npm run build

# 3. Run the test suite (ESM, uses --experimental-vm-modules under the hood)
npm test

# 4. Lint and format-check the source
npm run lint
npm run format:check

# 5. Run the CLI locally against your changes
npm start

# 6. If you added/changed CLI commands, regenerate shell completions
npm run generate:completions
```

### Updating Shell Completions

When you add new CLI commands, options, templates, or features, update the shell completions:

1. Edit `bin/generate-completions.ts` and update the relevant constants:
   - `COMMANDS` - List of subcommands
   - `TEMPLATES` - Available templates
   - `FEATURES` - Features for the `add` command
   - `PACKAGE_MANAGERS` - Supported package managers
   - `WALLETS` - Supported wallet adapters

2. Regenerate the completion scripts:
   ```bash
   npm run generate:completions
   ```

3. Test the completions in your shell (see `docs/shell-completions.md` for installation)

4. Commit both the generator changes and the generated files in `completions/`

## Accessibility (a11y) Testing

`tests/accessibility.test.tsx` and `tests/accessibility.mocked-wallet.test.tsx` run
`jest-axe` against real, rendered markup for the `default` template's components
(see `docs/accessibility-audit.md` for the full manual audit these automate a subset
of). These are ordinary Jest test files matched by `jest.config.mjs`'s `testMatch`,
so **`npm test` already runs them, and a `toHaveNoViolations()` failure fails the
suite like any other test** — no separate a11y-specific CI job exists or is needed.

In CI, the `Coverage threshold gate` job in `.github/workflows/ci.yml` runs
`npm test -- --coverage` on every PR and blocks the merge on any test failure,
including an axe violation in these two files. If you add or change a component
under `src/templates/default/src/components/`, run `npm test` locally before
pushing to catch a violation before CI does.

When adding a new component (or a new interactive state to an existing one) that
belongs in this coverage, add a case to whichever of the two files matches its
testing style:
- `tests/accessibility.test.tsx` — uses `./helpers`'s Context-Provider-based
  `render(el, { wallet })`. Use this for most components.
- `tests/accessibility.mocked-wallet.test.tsx` — uses
  `jest.unstable_mockModule` to make `useWallet()`/`useStellarBalances()` real
  `jest.fn()`s with per-test `mockReturnValue` control. Use this only when a
  component's test genuinely needs that (e.g. asserting the hook was called with
  specific arguments) — do **not** import from `./helpers` in this file, since
  `./helpers` statically imports the real `src/mocks/wallet-contexts-mock` and
  that import happens (per the ES module spec) before any
  `jest.unstable_mockModule` call in the same file could intercept it, silently
  making the mock never take effect.
### Changing dependencies

Whenever you add, remove or change a range in `package.json`, commit the
matching `package-lock.json` too (`npm install --package-lock-only` updates
only what changed). `npm ci` in CI refuses to install when the two disagree.
`npm run check:lockfile` reports any drift without installing anything, and
CI runs it before `npm ci` (#795).

`npm install` sets up a **pre-commit hook** (Husky + lint-staged) that runs
ESLint (`--fix`) and Prettier on staged files, so most style issues are
caught before they reach CI. It only checks staged files, so it stays fast.
If a file cannot be auto-fixed, the commit is blocked, fix it, `git add`
again, and retry.

### E2E tests (optional but recommended)

`npm test` **skips** the E2E suite by default because it performs real
`npm install` + `next build` runs (2-5 minutes each). Run them explicitly:

```bash
npm run test:e2e
```

See `tests/e2e/README.md` for details.

### Writing and running template unit tests

Template behavior is covered by the root Jest suite in `jest.config.mjs`.
This repo does **not** split templates into a Jest `projects` array. One
config runs every template, and the boundary between templates is the test
file plus the import path under `src/templates/<name>/`.

| Piece | Where it lives |
| --- | --- |
| Jest config | `jest.config.mjs` (one project: `testEnvironment: "node"`, ESM via `extensionsToTreatAsEsm`) |
| Template tests | `tests/**/*.test.ts` and `tests/**/*.test.tsx` |
| Shared mocks | `src/mocks/` and `tests/mocks/`. `moduleNameMapper` redirects wallet context, `@clack/prompts`, and `next/image` so tests never open a browser wallet or a real Next image pipeline |
| JS templates | The `templates/js-*/src/.+\\.js` transform compiles those modules as CJS. TypeScript templates stay on the ESM Babel transform. Importing a `js-*` template file with the ESM transform throws `Unexpected export statement in CJS module` |
| Snapshots | `toMatchSnapshot()` writes under `tests/**/__snapshots__/`. Commit the `.snap` file. Review the diff; do not regenerate it to hide a real markup change |

Run one template's tests:

```bash
npm test -- tests/components/TransactionStatusBadge.minimal.test.tsx
npm test -- tests/components/TransactionStatusBadge.minimal.test.tsx -u   # rewrite snapshots on purpose
```

Worked example: a snapshot test for the minimal template's status badge.
The import points at that template, the mock wallet comes from the shared
helper, and the snapshot locks the rendered markup.

```tsx
import { render } from "@testing-library/react";
import { TransactionStatusBadge } from "../../src/templates/minimal/src/components/TransactionStatusBadge";

it("matches the pending snapshot", () => {
  const { container } = render(<TransactionStatusBadge status="pending" />);
  expect(container).toMatchSnapshot();
});
```

The committed result is
`tests/components/__snapshots__/TransactionStatusBadge.minimal.test.tsx.snap`.
If the badge markup changes, the snapshot fails in `npm test` and in the
coverage-gate job. Update it only when the new markup is what you meant to
ship, and say so in the PR.

The pull request template links back to this section. Fill that checklist
before requesting review.

### Flaky tests

Occasionally a test fails intermittently for reasons unrelated to the change
under review (timing, network, filesystem races). If you hit one:

1. Re-run the failing test in isolation a few times to confirm it really is
   flaky and not a genuine regression introduced by your change.
2. If it's flaky, open a tracking issue describing the test name, the file,
   and what you observed (failure rate, error output, whether it reproduces
   locally or only in CI).
3. Quarantine the test by skipping it with `it.skip`/`describe.skip` (or
   `test.skip`), and add a comment directly above the skip referencing the
   tracking issue, e.g. `// Flaky: skipped pending #1234`.
4. Do not delete or silently leave a flaky test failing red. A skipped test
   with a tracking issue is visible and actionable; a deleted or ignored one
   is not.
5. Once the tracking issue is resolved, remove the skip in the same PR that
   fixes the underlying flakiness.

### CI pipeline (what must stay green)

Every PR runs the workflows in `.github/workflows/`:

| Job | Command | Purpose |
| --- | --- | --- |
| Lint & format | `npm run lint` + `npm run format:check` | Style/format gate. |
| Coverage gate | `npm test -- --coverage` | Fails the merge if coverage drops below the configured floor. |
| Build & verify | `npm run build` + `npm run verify:pack` | Ensures the package builds and contains the right files. |
| E2E (default) | scoped `tests/e2e/scaffold-default.e2e.test.ts` | Default template scaffolds and builds. |
| Pack guard | `npm run build` + `node scripts/check-pack-size.mjs` | Tarball/unpacked size thresholds. |
| Coverage report | `npm run test:coverage` | Posts a coverage summary as a PR comment. |
| Changelog check | `node scripts/check-changelog.mjs` | Fails PRs that change `src/templates/**` without a `CHANGELOG.md` entry (see [Changelog entries](#changelog-entries-for-template-changes)). |

If your change adds or modifies behavior, add or update tests so the
coverage gate stays green.

---

## Label Taxonomy

Labels are applied automatically; you don't need to add them manually.

### Area labels (`.github/labeler.yml`, by changed path)

| Label | Applied when changes touch |
| --- | --- |
| `area:cli` | `bin/**`, `src/lib/**` |
| `area:templates` | `src/templates/**` |
| `area:backend` | `backend/**`, `routes-d/**` |
| `area:docs` | `docs/**`, `**/*.md` |
| `area:ci` | `.github/**` |
| `area:tests` | `tests/**`, `**/*.test.ts`, `**/*.test.tsx`, `**/__tests__/**` |
| `area:scripts` | `scripts/**` |

### Size labels (size-label workflow, by changed-line count)

| Label | Total changed lines |
| --- | --- |
| `size/xs` | <= 10 |
| `size/s` | <= 50 |
| `size/m` | <= 200 |
| `size/l` | <= 800 |
| `size/xl` | > 800 |

### Triage labels (applied by maintainers)

Commonly used to route work: `good first issue`, `help wanted`, `product`,
`bug`, `enhancement`, `question`, `documentation`, `duplicate`, `invalid`,
`wontfix`. Pick issues filtered by these on the Issues tab.

`skip-changelog` is the opt-out for the changelog check described under
[Changelog entries for template changes](#changelog-entries-for-template-changes).

---

## Branch & PR Expectations

### Branch naming

Use a descriptive, type-prefixed branch:

```bash
git checkout -b feature/<short-description>
git checkout -b bugfix/<short-description>
git checkout -b docs/<short-description>
```

### Opening a PR

1. Push your branch to your fork.
2. Open a PR against `nextellarlabs/nextellar:main`.
3. Fill in the PR template (see `pr.md` for a full example). A good PR has:
   - An **Issues closed** list, one `Closes #NNN` line per issue the PR
     resolves. GitHub auto-closes the issue when the PR merges.
   - A **Summary** describing what changed and why.
   - A **Files changed** section listing every touched path.
   - A **Test plan** with the commands you ran and the expected result.
4. Request review from the maintainers.

### Closing issues from a PR

Always reference the issue with the `Closes` keyword so it is linked and
auto-closed on merge:

```
Closes #877
Closes #876
```

One PR may close several related issues, list each on its own `Closes #NNN`
line.

### Focus & scope

Keep PRs focused on a single concern (an issue or a tightly-related group of
issues). The path-based labeler will categorize it automatically, so you
don't need to set area/size labels yourself.

### Changelog entries for template changes

Everything under `src/templates/` ships into every project generated after the
next release, so changes there need a changelog entry. The **Changelog check**
workflow (`.github/workflows/changelog-check.yml`) fails a PR that changes any
file under `src/templates/` without also changing `CHANGELOG.md`.

To satisfy it, add a bullet under `## [Unreleased]` in `CHANGELOG.md` (under
`Added`, `Changed`, `Fixed` or `Removed`) describing the user-visible effect.
Link the issue, e.g. `(#1512)`.

If a template change genuinely needs no entry (a typo in a comment, a
formatting-only change, a test or story file), ask a maintainer to apply the
**`skip-changelog`** label to the PR. The check re-runs automatically when the
label is added or removed. Changes outside `src/templates/` are never checked.

You can run the same logic locally:

```bash
CHANGED_FILES="$(git diff --name-only origin/main...HEAD)" PR_LABELS='[]' node scripts/check-changelog.mjs
```

---

## Finding Issues to Work On

Filter issues on GitHub by label, e.g.:

```text
is:issue is:open label:"good first issue"
```

Read the issue description and any linked discussion before starting. When
you open a PR, reference the issue with `Closes #NNN` as described above.

---

Thank you for helping make Nextellar better! 🎉
