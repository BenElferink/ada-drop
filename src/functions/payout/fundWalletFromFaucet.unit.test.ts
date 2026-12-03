import { describe, expect, it } from "vitest";
import { MeshWallet } from "@meshsdk/core";
import {
  assertPreprodAddress,
  createPreprodWallet,
  parseMnemonic,
  resolveFundingSource,
} from "./fundWalletFromFaucet";

const words = MeshWallet.brew(false, 256) as string[];

const addressFor = async (networkId: 0 | 1) => {
  const wallet = new MeshWallet({
    networkId,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  return wallet.getChangeAddress();
};

describe("assertPreprodAddress", () => {
  it("accepts a testnet address", async () => {
    expect(() => assertPreprodAddress("")).toThrow();
    const testnet = await addressFor(0);
    expect(() => assertPreprodAddress(testnet)).not.toThrow();
  });

  it("refuses a mainnet address", async () => {
    const mainnet = await addressFor(1);
    expect(mainnet.startsWith("addr1")).toBe(true);
    expect(() => assertPreprodAddress(mainnet)).toThrow(/non-preprod/);
  });

  it("refuses a testnet prefix carrying a mainnet header", async () => {
    const { bech32 } = await import("bech32");
    const mainnet = await addressFor(1);
    const { words: w } = bech32.decode(mainnet, 1023);
    const forged = bech32.encode("addr_test", w, 1023);
    expect(() => assertPreprodAddress(forged)).toThrow(/network id 1/);
  });
});

describe("createPreprodWallet", () => {
  it("derives distinct preprod addresses per key index", async () => {
    const a = await createPreprodWallet(words);
    const b = await createPreprodWallet(words, { keyIndex: 1 });
    expect(a.address.startsWith("addr_test1")).toBe(true);
    expect(b.address.startsWith("addr_test1")).toBe(true);
    expect(a.address).not.toBe(b.address);
  });
});

describe("parseMnemonic / resolveFundingSource", () => {
  it("parses quoted, comma or newline separated words", () => {
    expect(parseMnemonic(`"${words.join(" ")}"`)).toEqual(words);
    expect(parseMnemonic(words.join(",\n"))).toEqual(words);
    expect(() => parseMnemonic("one two three")).toThrow(/got 3/);
  });

  it("prefers the mnemonic, then the faucet key, else none", () => {
    expect(
      resolveFundingSource({
        PREPROD_TEST_WALLET_MNEMONIC: words.join(" "),
        CARDANO_PREPROD_FAUCET_API_KEY: "k",
      }).kind,
    ).toBe("mnemonic");
    expect(
      resolveFundingSource({ CARDANO_PREPROD_FAUCET_API_KEY: "k" }),
    ).toEqual({ kind: "faucet", apiKey: "k" });
    expect(resolveFundingSource({}).kind).toBe("none");
  });
});
