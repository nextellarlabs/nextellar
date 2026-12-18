import { compareVersions } from "../src/lib/semver.js";

describe("compareVersions", () => {
  it.each([
    ["1.0.0-alpha", "1.0.0-alpha.1", -1],
    ["1.0.0-alpha.1", "1.0.0-alpha.beta", -1],
    ["1.0.0-alpha.beta", "1.0.0-beta", -1],
    ["1.0.0-beta.2", "1.0.0-beta.11", -1],
    ["1.0.0-beta.11", "1.0.0-rc.1", -1],
    ["1.0.0-rc.1", "1.0.0", -1],
    ["1.2.0", "1.2.0-beta.1", 1],
    ["1.2.0-beta.1+build.3", "1.2.0-beta.1+build.7", 0],
    ["1.2.0+001", "1.2.0+002", 0],
    ["1.2", "1.2.0", 0],
    ["1.2-beta.2", "1.2.0-beta.11", -1],
    ["1.2", "1.2.1", -1],
    ["1.10", "1.2.1", 1],
    ["9007199254740992.0.0", "9007199254740993.0.0", -1],
  ])("compares %s against %s", (a, b, order) => {
    expect(compareVersions(a, b)).toBe(order);
  });

  it.each([
    null,
    42,
    "",
    "latest",
    "99.bad.patch",
    "1.02.0",
    "1.2.0-rc.01",
    "1.2.0+",
    "1.2.3.4",
  ])("reports %j as unknown on either side", (invalid) => {
    expect(compareVersions(invalid, "1.0.0")).toBeNull();
    expect(compareVersions("1.0.0", invalid)).toBeNull();
  });
});
