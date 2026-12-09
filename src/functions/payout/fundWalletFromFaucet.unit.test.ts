import { describe, expect, it } from "vitest";
import { Client, PrivateKey, mainnet } from "@evolution-sdk/evolution";
import { MeshWallet } from "@meshsdk/core";
import {
  assertPreprodAddress,
  createPreprodWallet,
  parseMnemonic,
  resolveFundingSource,
} from "./fundWalletFromFaucet";
import { createPreprodProvider } from "./preprodProvider";

const words = PrivateKey.generateMnemonic(256).split(" ");
const { provider } = createPreprodProvider({});

const mainnetAddress = async () => {
  const { Address } = await import("@evolution-sdk/evolution");
  const client = Client.make(mainnet).withSeed({ mnemonic: words.join(" ") });
  return Address.toBech32(await client.address());
};

describe("assertPreprodAddress", () => {
  it("accepts a testnet address", async () => {
    expect(() => assertPreprodAddress("")).toThrow();
    const { address } = await createPreprodWallet(words, { provider });
    expect(() => assertPreprodAddress(address)).not.toThrow();
  });

  it("refuses a mainnet address", async () => {
    const address = await mainnetAddress();
    expect(address.startsWith("addr1")).toBe(true);
    expect(() => assertPreprodAddress(address)).toThrow(/non-preprod/);
  });

  it("refuses a testnet prefix carrying a mainnet header", async () => {
    const { bech32 } = await import("bech32");
    const { words: w } = bech32.decode(await mainnetAddress(), 1023);
    const forged = bech32.encode("addr_test", w, 1023);
    expect(() => assertPreprodAddress(forged)).toThrow(/network id 1/);
  });
});

describe("createPreprodWallet", () => {
  it("derives distinct preprod addresses per key index", async () => {
    const a = await createPreprodWallet(words, { provider });
    const b = await createPreprodWallet(words, { provider, keyIndex: 1 });
    expect(a.address.startsWith("addr_test1")).toBe(true);
    expect(b.address.startsWith("addr_test1")).toBe(true);
    expect(a.address).not.toBe(b.address);
  });

  it("derives the same addresses as the Mesh wallets it replaces (m/1852'/1815'/account'/0/key)", async () => {
    for (const opts of [{}, { keyIndex: 3 }, { accountIndex: 2 }, { accountIndex: 1, keyIndex: 50 }]) {
      const mesh = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words }, ...opts });
      await mesh.init();
      const evo = await createPreprodWallet(words, { provider, ...opts });
      expect(evo.address).toBe(await mesh.getChangeAddress());
    }
  });

  it("refuses a provider that is not preprod", async () => {
    const notPreprod = Client.make(mainnet).withKoios({ baseUrl: "https://api.koios.rest/api/v1" });
    await expect(createPreprodWallet(words, { provider: notPreprod })).rejects.toThrow(/not preprod/);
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
