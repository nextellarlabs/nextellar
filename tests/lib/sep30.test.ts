import { StellarToml } from "@stellar/stellar-sdk";
import {
  discoverSep30RecoveryServer,
  registerSep30Account,
  recoverSep30Account,
  signSep30Transaction,
} from "../../src/templates/default/src/lib/sep30";

const mockResolve = jest.spyOn(StellarToml.Resolver, "resolve");

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const TEST_IDENTITY = {
  role: "owner",
  auth_methods: [{ type: "stellar_address", value: "GSIGNER1" }],
};

describe("sep30 (#1052, #1425)", () => {
  beforeEach(() => {
    mockResolve.mockReset();
    global.fetch = jest.fn();
  });

  // ── Discovery ───────────────────────────────────────────────────────────────

  describe("discoverSep30RecoveryServer", () => {
    it("discovers RECOVERY_SIGNER from stellar.toml", async () => {
      mockResolve.mockResolvedValue({
        RECOVERY_SIGNER: "https://recovery.example.org",
        SIGNING_KEY: "G_SIGNER",
      } as never);

      const result = await discoverSep30RecoveryServer("example.com");
      expect(result.serverUrl).toBe("https://recovery.example.org");
      expect(result.signingKey).toBe("G_SIGNER");
    });

    it("throws when RECOVERY_SIGNER is absent", async () => {
      mockResolve.mockResolvedValue({} as never);
      await expect(discoverSep30RecoveryServer("example.com")).rejects.toThrow(
        /RECOVERY_SIGNER/,
      );
    });
  });

  // ── registerSep30Account ────────────────────────────────────────────────────

  describe("registerSep30Account", () => {
    it("calls PUT /accounts/{address} with the identities body", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(jsonResponse({}));

      await registerSep30Account({
        serverUrl: "https://recovery.example.org",
        accountId: "G_ACCOUNT",
        authToken: "jwt-token",
        identities: [TEST_IDENTITY],
      });

      const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [
        string,
        RequestInit & { headers: Headers },
      ];
      expect(url).toBe("https://recovery.example.org/accounts/G_ACCOUNT");
      expect(init.method).toBe("PUT");
      expect(init.headers.get("Authorization")).toBe("Bearer jwt-token");
      expect(JSON.parse(init.body as string)).toEqual({
        identities: [TEST_IDENTITY],
      });
    });

    it("percent-encodes the account ID in the URL path", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(jsonResponse({}));

      // Stellar G-addresses are base32 and won't contain special chars in
      // practice, but the encoding must still round-trip correctly.
      await registerSep30Account({
        serverUrl: "https://recovery.example.org",
        accountId: "GACCOUNT+TEST",
        authToken: "jwt",
        identities: [TEST_IDENTITY],
      });

      const [url] = (global.fetch as jest.Mock).mock.calls[0] as [string];
      expect(url).toBe("https://recovery.example.org/accounts/GACCOUNT%2BTEST");
    });

    it("sets Authorization and Content-Type headers", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(jsonResponse({}));

      await registerSep30Account({
        serverUrl: "https://recovery.example.org",
        accountId: "GACCOUNT",
        authToken: "sep10-jwt",
        identities: [TEST_IDENTITY],
      });

      const [, init] = (global.fetch as jest.Mock).mock.calls[0] as [
        string,
        RequestInit & { headers: Headers },
      ];
      expect(init.headers.get("Authorization")).toBe("Bearer sep10-jwt");
      expect(init.headers.get("Content-Type")).toBe("application/json");
    });

    it("rejects http:// server URLs", async () => {
      await expect(
        registerSep30Account({
          serverUrl: "http://recovery.example.org",
          accountId: "GACCOUNT",
          authToken: "jwt",
          identities: [TEST_IDENTITY],
        }),
      ).rejects.toThrow(/must use https/);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("allows http:// when allowHttp is true", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(jsonResponse({}));

      await expect(
        registerSep30Account({
          serverUrl: "http://recovery.example.org",
          accountId: "GACCOUNT",
          authToken: "jwt",
          identities: [TEST_IDENTITY],
          allowHttp: true,
        }),
      ).resolves.toBeUndefined();
    });

    it("throws Sep30 error on non-2xx response", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(
        jsonResponse({ error: "unauthorized" }, 401),
      );

      await expect(
        registerSep30Account({
          serverUrl: "https://recovery.example.org",
          accountId: "GACCOUNT",
          authToken: "bad-jwt",
          identities: [TEST_IDENTITY],
        }),
      ).rejects.toThrow(/SEP-30 request failed \(401\)/);
    });
  });

  // ── signSep30Transaction ────────────────────────────────────────────────────

  describe("signSep30Transaction", () => {
    it("calls POST /accounts/{address}/sign/{signing_address} with JWT", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(
        jsonResponse({ signature: "SIG", network_passphrase: "Test SDF" }),
      );

      const result = await signSep30Transaction({
        serverUrl: "https://recovery.example.org",
        accountId: "GACCOUNT",
        signingAddress: "GSIGNING",
        transaction: "AAAA...",
        authToken: "sep10-jwt",
      });

      const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [
        string,
        RequestInit & { headers: Headers },
      ];
      expect(url).toBe(
        "https://recovery.example.org/accounts/GACCOUNT/sign/GSIGNING",
      );
      expect(init.method).toBe("POST");
      expect(init.headers.get("Authorization")).toBe("Bearer sep10-jwt");
      expect(JSON.parse(init.body as string)).toEqual({
        transaction: "AAAA...",
      });
      expect(result.signature).toBe("SIG");
    });

    it("percent-encodes both account ID and signing address in the path", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(
        jsonResponse({ signature: "SIG", network_passphrase: "Test SDF" }),
      );

      await signSep30Transaction({
        serverUrl: "https://recovery.example.org",
        accountId: "GACCOUNT+1",
        signingAddress: "GSIGNING+2",
        transaction: "XDR",
        authToken: "jwt",
      });

      const [url] = (global.fetch as jest.Mock).mock.calls[0] as [string];
      expect(url).toBe(
        "https://recovery.example.org/accounts/GACCOUNT%2B1/sign/GSIGNING%2B2",
      );
    });

    it("rejects http:// server URLs", async () => {
      await expect(
        signSep30Transaction({
          serverUrl: "http://recovery.example.org",
          accountId: "GACCOUNT",
          signingAddress: "GSIGNING",
          transaction: "XDR",
          authToken: "jwt",
        }),
      ).rejects.toThrow(/must use https/);
    });
  });

  // ── recoverSep30Account ─────────────────────────────────────────────────────

  describe("recoverSep30Account", () => {
    it("calls POST /accounts/{address} with identities and JWT", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(
        jsonResponse({
          transaction: "AAAA...",
          network_passphrase: "Test SDF",
        }),
      );

      const result = await recoverSep30Account({
        serverUrl: "https://recovery.example.org",
        accountId: "G_ACCOUNT",
        identities: [TEST_IDENTITY],
        authToken: "sep10-jwt",
      });

      const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [
        string,
        RequestInit & { headers: Headers },
      ];
      expect(url).toBe("https://recovery.example.org/accounts/G_ACCOUNT");
      expect(init.method).toBe("POST");
      expect(init.headers.get("Authorization")).toBe("Bearer sep10-jwt");
      expect(JSON.parse(init.body as string)).toEqual({
        identities: [TEST_IDENTITY],
      });
      expect(result.transaction).toBe("AAAA...");
    });

    it("percent-encodes the account ID in the URL path", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(
        jsonResponse({ transaction: "XDR", network_passphrase: "Test SDF" }),
      );

      await recoverSep30Account({
        serverUrl: "https://recovery.example.org",
        accountId: "GACCOUNT+TEST",
        identities: [TEST_IDENTITY],
        authToken: "jwt",
      });

      const [url] = (global.fetch as jest.Mock).mock.calls[0] as [string];
      expect(url).toBe("https://recovery.example.org/accounts/GACCOUNT%2BTEST");
    });

    it("sends the SEP-10 JWT as a Bearer token", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(
        jsonResponse({ transaction: "XDR", network_passphrase: "Test SDF" }),
      );

      await recoverSep30Account({
        serverUrl: "https://recovery.example.org",
        accountId: "GACCOUNT",
        identities: [TEST_IDENTITY],
        authToken: "my-sep10-jwt",
      });

      const [, init] = (global.fetch as jest.Mock).mock.calls[0] as [
        string,
        RequestInit & { headers: Headers },
      ];
      expect(init.headers.get("Authorization")).toBe("Bearer my-sep10-jwt");
    });

    it("rejects http:// server URLs", async () => {
      await expect(
        recoverSep30Account({
          serverUrl: "http://recovery.example.org",
          accountId: "GACCOUNT",
          identities: [TEST_IDENTITY],
          authToken: "jwt",
        }),
      ).rejects.toThrow(/must use https/);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("throws on non-2xx response", async () => {
      (global.fetch as jest.Mock).mockResolvedValue(
        jsonResponse({ message: "not found" }, 404),
      );

      await expect(
        recoverSep30Account({
          serverUrl: "https://recovery.example.org",
          accountId: "GACCOUNT",
          identities: [TEST_IDENTITY],
          authToken: "jwt",
        }),
      ).rejects.toThrow(/SEP-30 request failed \(404\)/);
    });
  });
});
