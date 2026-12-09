import { describe, expect, it } from "vitest";
import { cip30BalanceToAssets } from "./cip30Utxos";

describe("cip30BalanceToAssets (token loading without Mesh, #147)", () => {
  it("lists the native assets of a CIP-30 balance", () => {
    const hex = "821b00000002dfdc1c34a1581cf0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9aa14762656e74657374182a";
    expect(cip30BalanceToAssets(hex)).toEqual([
      { unit: "f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a62656e74657374", quantity: "42" },
    ]);
  });

  it("is empty for an ADA-only balance", () => {
    expect(cip30BalanceToAssets("1b00000002540be400")).toEqual([]);
  });
});
