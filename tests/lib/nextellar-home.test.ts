import os from "os";
import path from "path";
import {
  NEXTELLAR_DIRNAME,
  getNextellarHomeDir,
  getNextellarHomeStateDir,
} from "../../src/lib/nextellar-home";

describe("nextellar-home", () => {
  const originalOverride = process.env.NEXTELLAR_HOME_OVERRIDE;

  afterEach(() => {
    if (originalOverride === undefined) {
      delete process.env.NEXTELLAR_HOME_OVERRIDE;
    } else {
      process.env.NEXTELLAR_HOME_OVERRIDE = originalOverride;
    }
  });

  it("falls back to os.homedir() when no override is set", () => {
    delete process.env.NEXTELLAR_HOME_OVERRIDE;
    expect(getNextellarHomeDir()).toBe(os.homedir());
  });

  it("honors NEXTELLAR_HOME_OVERRIDE when set", () => {
    process.env.NEXTELLAR_HOME_OVERRIDE = "/tmp/some-override";
    expect(getNextellarHomeDir()).toBe("/tmp/some-override");
  });

  it("recomputes the override on every call rather than caching it at import time", () => {
    process.env.NEXTELLAR_HOME_OVERRIDE = "/tmp/first-override";
    expect(getNextellarHomeDir()).toBe("/tmp/first-override");

    process.env.NEXTELLAR_HOME_OVERRIDE = "/tmp/second-override";
    expect(getNextellarHomeDir()).toBe("/tmp/second-override");
  });

  it("joins the state dir using the shared NEXTELLAR_DIRNAME constant", () => {
    process.env.NEXTELLAR_HOME_OVERRIDE = "/tmp/some-override";
    expect(getNextellarHomeStateDir()).toBe(
      path.join("/tmp/some-override", NEXTELLAR_DIRNAME),
    );
  });

  it("exposes the dirname constant as '.nextellar'", () => {
    expect(NEXTELLAR_DIRNAME).toBe(".nextellar");
  });
});
