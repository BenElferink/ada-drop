import { describe, expect, it } from "vitest";
import { Client, PrivateKey, mainnet } from "@evolution-sdk/evolution";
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

  it("derives the same addresses as the Mesh wallets it replaced (m/1852'/1815'/account'/0/key)", async () => {
    // Frozen from Mesh 1.9 MeshWallet.getChangeAddress() before Mesh was removed (#147).
    const vector = ("abandon ".repeat(23) + "art").split(" ");
    const expected: [{ accountIndex?: number; keyIndex?: number }, string][] = [
      [{}, "addr_test1qqqt0pru382hy9vjlsxv3ye02z50sfvt8xunscg5pgden77z73dpdfng2ctw2ekqplqgrljelz7h4dneac27nn3qx3rqqpavzj"],
      [{ keyIndex: 3 }, "addr_test1qqw7lmfxspq4pc8rlqfsv568vg6ta4s0czq0we4dlpdnzk7z73dpdfng2ctw2ekqplqgrljelz7h4dneac27nn3qx3rql0dqjz"],
      [{ accountIndex: 2 }, "addr_test1qzyvhu08nqvmwwnz5wszgjmhmn7ykmrzkdhcnw2s0elerls6nyfe6kqakr9vup485srdmyj7d06jy357u4jhvr726peq0vw4sw"],
      [{ accountIndex: 1, keyIndex: 50 }, "addr_test1qzakgw8p39k3wklh0f0qjryqpgwdm5uagktq0rrgtprn7hvwmpzru5kuf4mpmvtaf0hlsjtz7t4r2h7tj9v3c02dhljq6ruw27"],
    ];
    for (const [opts, address] of expected) {
      const evo = await createPreprodWallet(vector, { provider, ...opts });
      expect(evo.address).toBe(address);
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
