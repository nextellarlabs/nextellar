type Precedence = -1 | 0 | 1;

const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseVersion(value: unknown) {
  if (typeof value !== "string") return null;
  const match = VERSION.exec(value.trim());
  if (!match) return null;

  const [, major, minor, patch = "0", suffix] = match;
  const prerelease = suffix?.split(".") ?? [];
  if (prerelease.some((identifier) => /^0\d+$/.test(identifier))) return null;

  return { core: [major, minor, patch], prerelease };
}

function compareIdentifiers(left: string, right: string): Precedence {
  if (left === right) return 0;
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);

  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  if (leftNumeric && left.length !== right.length) {
    return left.length < right.length ? -1 : 1;
  }
  return left < right ? -1 : 1;
}

/** Compare SemVer precedence, treating a missing patch as zero for legacy versions. */
export function compareVersions(a: unknown, b: unknown): Precedence | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;

  for (const [index, identifier] of left.core.entries()) {
    const order = compareIdentifiers(identifier, right.core[index]);
    if (order !== 0) return order;
  }

  if (left.prerelease.length === 0)
    return right.prerelease.length === 0 ? 0 : 1;
  if (right.prerelease.length === 0) return -1;

  for (const [index, identifier] of left.prerelease.entries()) {
    const counterpart = right.prerelease[index];
    if (counterpart === undefined) return 1;

    const order = compareIdentifiers(identifier, counterpart);
    if (order !== 0) return order;
  }
  return left.prerelease.length === right.prerelease.length ? 0 : -1;
}
