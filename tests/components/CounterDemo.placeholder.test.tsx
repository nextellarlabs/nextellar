/**
 * @jest-environment jsdom
 *
 * Render tests for CounterDemo against the real useSorobanContract hook and
 * real contracts-template config (#1384). Verifies that freshly scaffolded
 * apps with C_REPLACE_WITH_YOUR_CONTRACT_ID render a setup hint instead of
 * crashing during render.
 */
import React from "react";
import { render, screen, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { jest } from "@jest/globals";
import { rpc, xdr } from "@stellar/stellar-sdk";
import CounterDemo from "../../src/templates/defi/src/components/CounterDemo";
import {
  CONTRACTS,
  PLACEHOLDER_CONTRACT_ID,
} from "../../src/templates/contracts-template/src/lib/contracts/index";

const VALID_CONTRACT_ID =
  "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";

describe("CounterDemo placeholder contract ID guard (#1384)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("renders a setup hint instead of throwing when CONTRACTS.COUNTER is the default placeholder", () => {
    const simulateSpy = jest.spyOn(rpc.Server.prototype, "simulateTransaction");

    expect(CONTRACTS.COUNTER).toBe(PLACEHOLDER_CONTRACT_ID);
    expect(() => render(<CounterDemo />)).not.toThrow();

    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(
      screen.getByText(/Contract not configured yet/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText("NEXT_PUBLIC_COUNTER_CONTRACT_ID"),
    ).toBeInTheDocument();
    expect(screen.getByText(PLACEHOLDER_CONTRACT_ID)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Increment count/i }),
    ).not.toBeInTheDocument();
    expect(simulateSpy).not.toHaveBeenCalled();
  });

  it("renders a setup hint instead of throwing when given a malformed contract ID", () => {
    const simulateSpy = jest.spyOn(rpc.Server.prototype, "simulateTransaction");

    expect(() =>
      render(<CounterDemo contractId="not-a-valid-contract-id" />),
    ).not.toThrow();

    expect(
      screen.getByText(/Contract not configured yet/i),
    ).toBeInTheDocument();
    expect(screen.getByText("not-a-valid-contract-id")).toBeInTheDocument();
    expect(simulateSpy).not.toHaveBeenCalled();
  });

  it("renders the interactive counter UI when given a valid StrKey contract ID", async () => {
    jest.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      result: { retval: xdr.ScVal.scvI32(7) },
      minResourceFee: "100",
      latestLedger: 100,
    } as never);

    await act(async () => {
      render(<CounterDemo contractId={VALID_CONTRACT_ID} />);
    });

    expect(
      screen.queryByText(/Contract not configured yet/i),
    ).not.toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Increment count/i }),
    ).toBeEnabled();
    expect(screen.getByText(VALID_CONTRACT_ID)).toBeInTheDocument();
  });
});
