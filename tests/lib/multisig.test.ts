import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  hash,
  xdr,
} from "@stellar/stellar-sdk";
import {
  buildMultisigTransaction,
  createMultisigSession,
  evaluateSignatures,
  MAX_SIGNATURES,
  MultisigError,
  requiredWeightFor,
  thresholdLevelForOperation,
  thresholdLevelForTransaction,
  thresholdLevelsBySource,
  type MultisigAccount,
} from "../../src/templates/default/src/lib/multisig";

const PASSPHRASE = Networks.TESTNET;

/** Deterministic keypairs so failures are reproducible. */
const kp = (seedByte: number) =>
  Keypair.fromRawEd25519Seed(Buffer.alloc(32, seedByte));
const master = kp(1);
const alice = kp(2);
const bob = kp(3);
const carol = kp(4);
const outsider = kp(5);

/** Mocked Horizon account: 2-of-3 for payments (med 2), 3 for admin ops (high 3). */
function multiSignerAccount(
  overrides: Partial<MultisigAccount> = {},
): MultisigAccount {
  return {
    id: master.publicKey(),
    thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 3 },
    signers: [
      { key: master.publicKey(), weight: 0, type: "ed25519_public_key" },
      { key: alice.publicKey(), weight: 1, type: "ed25519_public_key" },
      { key: bob.publicKey(), weight: 1, type: "ed25519_public_key" },
      { key: carol.publicKey(), weight: 1, type: "ed25519_public_key" },
    ],
    ...overrides,
  };
}

function paymentTx(
  ops = [
    Operation.payment({
      destination: outsider.publicKey(),
      asset: Asset.native(),
      amount: "10",
    }),
  ],
) {
  return buildMultisigTransaction({
    source: new Account(master.publicKey(), "100"),
    operations: ops,
    networkPassphrase: PASSPHRASE,
  });
}

/** What a co-signer's wallet hands back: the same tx, signed by them. */
function signedCopy(xdr: string, ...signers: Keypair[]): string {
  const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE);
  signers.forEach((s) => tx.sign(s));
  return tx.toXDR();
}

describe("multisig (#1059)", () => {
  describe("threshold levels", () => {
    it("classifies operations per Stellar's threshold table", () => {
      expect(thresholdLevelForOperation({ type: "payment" })).toBe("medium");
      expect(thresholdLevelForOperation({ type: "bumpSequence" })).toBe("low");
      expect(thresholdLevelForOperation({ type: "allowTrust" })).toBe("low");
      expect(thresholdLevelForOperation({ type: "accountMerge" })).toBe("high");
      expect(
        thresholdLevelForOperation({ type: "setOptions", homeDomain: "x" }),
      ).toBe("medium");
      expect(
        thresholdLevelForOperation({ type: "setOptions", signer: {} }),
      ).toBe("high");
      expect(
        thresholdLevelForOperation({ type: "setOptions", medThreshold: 2 }),
      ).toBe("high");
    });

    it("uses the highest level across operations", () => {
      const tx = paymentTx([
        Operation.bumpSequence({ bumpTo: "200" }),
        Operation.setOptions({
          signer: { ed25519PublicKey: outsider.publicKey(), weight: 1 },
        }),
      ]);
      expect(thresholdLevelForTransaction(tx)).toBe("high");
    });

    it("treats a zero threshold as needing weight 1", () => {
      const account = multiSignerAccount({
        thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
      });
      expect(requiredWeightFor(account, "medium")).toBe(1);
      expect(requiredWeightFor(multiSignerAccount(), "high")).toBe(3);
    });
  });

  describe("createMultisigSession", () => {
    it("tracks signers and detects when the 2-of-3 threshold is met", () => {
      const unsigned = paymentTx().toXDR();
      const session = createMultisigSession({
        transaction: unsigned,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });

      let status = session.status();
      expect(status).toMatchObject({
        thresholdLevel: "medium",
        requiredWeight: 2,
        signedWeight: 0,
        thresholdMet: false,
      });
      expect(status.pendingSigners.map((s) => s.key)).toEqual(
        [alice, bob, carol].map((k) => k.publicKey()),
      );

      status = session.addSignedXdr(signedCopy(unsigned, alice));
      expect(status.signedWeight).toBe(1);
      expect(status.thresholdMet).toBe(false);

      status = session.addSignedXdr(signedCopy(unsigned, bob));
      expect(status.signedWeight).toBe(2);
      expect(status.thresholdMet).toBe(true);
      expect(status.pendingSigners.map((s) => s.key)).toEqual([
        carol.publicKey(),
      ]);

      // The merged envelope carries both signatures and verifies.
      const merged = TransactionBuilder.fromXDR(session.toXDR(), PASSPHRASE);
      expect(merged.signatures).toHaveLength(2);
      expect(
        evaluateSignatures(merged, multiSignerAccount()).thresholdMet,
      ).toBe(true);
    });

    it("does not double count a signer who signs twice", () => {
      const unsigned = paymentTx().toXDR();
      const session = createMultisigSession({
        transaction: unsigned,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });
      session.addSignedXdr(signedCopy(unsigned, alice));
      const status = session.addSignedXdr(signedCopy(unsigned, alice));
      expect(status.signedWeight).toBe(1);
      expect(session.transaction.signatures).toHaveLength(1);
    });

    it("needs the high threshold for signer changes", () => {
      const tx = paymentTx([
        Operation.setOptions({
          signer: { ed25519PublicKey: outsider.publicKey(), weight: 1 },
        }),
      ]);
      const session = createMultisigSession({
        transaction: tx,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });
      session.signWith(alice);
      expect(session.signWith(bob).thresholdMet).toBe(false);
      expect(session.signWith(carol)).toMatchObject({
        thresholdLevel: "high",
        signedWeight: 3,
        thresholdMet: true,
      });
    });

    it("reports signatures from non-signers as unknown and does not count them", () => {
      const session = createMultisigSession({
        transaction: paymentTx(),
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });
      session.signWith(alice);
      const status = session.signWith(outsider);
      expect(status.signedWeight).toBe(1);
      expect(status.unknownSignatures).toBe(1);
    });

    it("ignores a forged signature that reuses a signer's hint", () => {
      const tx = paymentTx();
      const session = createMultisigSession({
        transaction: tx,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });
      // Outsider signs, then we relabel the signature with Alice's hint.
      const forged = TransactionBuilder.fromXDR(tx.toXDR(), PASSPHRASE);
      forged.sign(outsider);
      const sig = forged.signatures[0];
      const decorated = new xdr.DecoratedSignature({
        hint: alice.signatureHint(),
        signature: sig.signature(),
      });
      session.transaction.signatures.push(decorated);
      expect(session.status().signedWeight).toBe(0);
    });

    it("rejects a signed copy of a different transaction", () => {
      const session = createMultisigSession({
        transaction: paymentTx(),
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });
      const other = buildMultisigTransaction({
        source: new Account(master.publicKey(), "500"),
        operations: [Operation.bumpSequence({ bumpTo: "900" })],
        networkPassphrase: PASSPHRASE,
      });
      other.sign(alice);
      expect(() => session.addSignedXdr(other.toXDR())).toThrow(MultisigError);
    });

    it("rejects invalid XDR and invalid raw signatures", () => {
      expect(() =>
        createMultisigSession({
          transaction: "not-xdr",
          networkPassphrase: PASSPHRASE,
          account: multiSignerAccount(),
        }),
      ).toThrow(MultisigError);

      const session = createMultisigSession({
        transaction: paymentTx(),
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });
      const bogus = Buffer.alloc(64, 7).toString("base64");
      expect(() => session.addSignature(alice.publicKey(), bogus)).toThrow(
        MultisigError,
      );
    });

    it("accepts a raw signature produced elsewhere (e.g. a hardware wallet)", () => {
      const tx = paymentTx();
      const session = createMultisigSession({
        transaction: tx,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });
      const signature = bob.sign(tx.hash()).toString("base64");
      expect(
        session.addSignature(bob.publicKey(), signature).signedWeight,
      ).toBe(1);
    });

    it("counts pre-authorized transaction and hash(x) signers", () => {
      const tx = paymentTx();
      const preimage = Buffer.from("open sesame");
      const account = multiSignerAccount({
        signers: [
          {
            key: StrKey.encodePreAuthTx(tx.hash()),
            weight: 1,
            type: "preauth_tx",
          },
          {
            key: StrKey.encodeSha256Hash(hash(preimage)),
            weight: 1,
            type: "sha256_hash",
          },
          {
            key: "PBADSIGNEDPAYLOAD",
            weight: 5,
            type: "ed25519_signed_payload",
          },
        ],
      });
      const session = createMultisigSession({
        transaction: tx,
        networkPassphrase: PASSPHRASE,
        account,
      });
      expect(session.status().signedWeight).toBe(1); // preauth counts immediately

      tx.signHashX(preimage);
      const status = session.status();
      expect(status.signedWeight).toBe(2);
      expect(status.thresholdMet).toBe(true);
      expect(
        status.signers.find((s) => s.type === "ed25519_signed_payload"),
      ).toMatchObject({ supported: false, signed: false });
    });

    it("lets the caller override the threshold level", () => {
      const session = createMultisigSession({
        transaction: paymentTx(),
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
        thresholdLevel: "low",
      });
      expect(session.signWith(alice).thresholdMet).toBe(true);
    });
  });

  it("requires at least one operation to build", () => {
    expect(() =>
      buildMultisigTransaction({
        source: new Account(master.publicKey(), "1"),
        operations: [],
        networkPassphrase: PASSPHRASE,
      }),
    ).toThrow(MultisigError);
  });

  describe("mixed-source transactions", () => {
    const secondMaster = kp(10);
    const dave = kp(11);
    const eve = kp(12);

    function secondAccount(
      overrides: Partial<MultisigAccount> = {},
    ): MultisigAccount {
      return {
        id: secondMaster.publicKey(),
        thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 3 },
        signers: [
          {
            key: secondMaster.publicKey(),
            weight: 0,
            type: "ed25519_public_key",
          },
          { key: dave.publicKey(), weight: 1, type: "ed25519_public_key" },
          { key: eve.publicKey(), weight: 2, type: "ed25519_public_key" },
        ],
        ...overrides,
      };
    }

    it("groups operations by effective source and keeps at least low for tx source", () => {
      const tx = paymentTx([
        Operation.payment({
          source: secondMaster.publicKey(),
          destination: outsider.publicKey(),
          asset: Asset.native(),
          amount: "5",
        }),
        Operation.setOptions({
          source: secondMaster.publicKey(),
          signer: { ed25519PublicKey: outsider.publicKey(), weight: 1 },
        }),
      ]);

      expect(thresholdLevelsBySource(tx)).toEqual({
        [master.publicKey()]: "low",
        [secondMaster.publicKey()]: "high",
      });
    });

    it("evaluates each source threshold independently and requires all to be met", () => {
      const tx = paymentTx([
        Operation.bumpSequence({ bumpTo: "200" }),
        Operation.payment({
          source: secondMaster.publicKey(),
          destination: outsider.publicKey(),
          asset: Asset.native(),
          amount: "5",
        }),
      ]);

      const session = createMultisigSession({
        transaction: tx,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
        accounts: [secondAccount()],
      });

      // Master only needs low (1), secondMaster needs medium (2).
      let status = session.signWith(alice);
      expect(status.thresholdLevel).toBe("low");
      expect(status.signedWeight).toBe(1);
      expect(status.thresholdMet).toBe(false);
      expect(status.unknownSignatures).toBe(0);
      expect(status.sourceStatuses).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: master.publicKey(),
            thresholdLevel: "low",
            thresholdMet: true,
          }),
          expect.objectContaining({
            source: secondMaster.publicKey(),
            thresholdLevel: "medium",
            requiredWeight: 2,
            signedWeight: 0,
            thresholdMet: false,
          }),
        ]),
      );

      // Dave (weight 1) is not enough for secondMaster's medium threshold (2).
      status = session.signWith(dave);
      expect(status.thresholdMet).toBe(false);
      expect(status.unknownSignatures).toBe(0);

      // Eve (weight 2) satisfies secondMaster's medium threshold; both sources are now met.
      status = session.signWith(eve);
      expect(status.thresholdMet).toBe(true);
      expect(status.unknownSignatures).toBe(0);
    });

    it("marks missing operation source accounts as unmet", () => {
      const tx = paymentTx([
        Operation.bumpSequence({ bumpTo: "200" }),
        Operation.payment({
          source: secondMaster.publicKey(),
          destination: outsider.publicKey(),
          asset: Asset.native(),
          amount: "5",
        }),
      ]);

      // Only the transaction source account is provided.
      const session = createMultisigSession({
        transaction: tx,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });

      const status = session.signWith(alice);
      expect(status.signedWeight).toBe(1);
      expect(status.thresholdMet).toBe(false);
      expect(
        status.sourceStatuses.find(
          (s) => s.source === secondMaster.publicKey(),
        ),
      ).toMatchObject({
        source: secondMaster.publicKey(),
        thresholdLevel: "medium",
        thresholdMet: false,
        missingAccount: true,
      });
    });
  });

  describe("fee-bump transactions", () => {
    const feeSource = kp(20);

    function wrapFeeBump(inner: ReturnType<typeof paymentTx>) {
      return TransactionBuilder.buildFeeBumpTransaction(
        feeSource.publicKey(),
        "1000",
        inner,
        PASSPHRASE,
      );
    }

    it("uses the inner transaction hash, operations, and signatures consistently", () => {
      const inner = paymentTx();
      const feeBump = wrapFeeBump(inner);

      const session = createMultisigSession({
        transaction: feeBump,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });

      // Co-signers sign the inner transaction XDR.
      const aliceSignedInner = signedCopy(inner.toXDR(), alice);
      let status = session.addSignedXdr(aliceSignedInner);
      expect(status.signedWeight).toBe(1);
      expect(status.thresholdMet).toBe(false);

      // Co-signer can also return a fee-bump wrapping the signed inner tx.
      const bobInner = TransactionBuilder.fromXDR(inner.toXDR(), PASSPHRASE);
      bobInner.sign(bob);
      const bobFeeBumpXdr = wrapFeeBump(
        bobInner as ReturnType<typeof paymentTx>,
      ).toXDR();

      status = session.addSignedXdr(bobFeeBumpXdr);
      expect(status.signedWeight).toBe(2);
      expect(status.thresholdMet).toBe(true);
      expect(status.unknownSignatures).toBe(0);

      // Re-parsing the session XDR preserves the inner signatures and verifies.
      const reparsed = TransactionBuilder.fromXDR(session.toXDR(), PASSPHRASE);
      expect(
        evaluateSignatures(reparsed, multiSignerAccount()).thresholdMet,
      ).toBe(true);
    });

    it("does not count outer fee-bump signatures toward inner transaction signers", () => {
      const inner = paymentTx();
      const feeBump = wrapFeeBump(inner);
      // Signing the outer fee-bump with alice signs the outer hash, not the inner hash.
      feeBump.sign(alice);

      const status = evaluateSignatures(feeBump, multiSignerAccount());
      expect(status.signedWeight).toBe(0);
      expect(status.thresholdMet).toBe(false);
    });

    it("rejects a fee-bump wrapping a different inner transaction", () => {
      const inner = paymentTx();
      const feeBump = wrapFeeBump(inner);
      const session = createMultisigSession({
        transaction: feeBump,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });

      const otherInner = buildMultisigTransaction({
        source: new Account(master.publicKey(), "500"),
        operations: [Operation.bumpSequence({ bumpTo: "900" })],
        networkPassphrase: PASSPHRASE,
      });
      otherInner.sign(alice);
      const otherFeeBump = wrapFeeBump(otherInner);

      expect(() => session.addSignedXdr(otherFeeBump.toXDR())).toThrow(
        MultisigError,
      );
    });
  });

  describe("20-signature limit", () => {
    it("allows up to 20 unique signatures and deduplicates repeats at the cap", () => {
      const unsigned = paymentTx().toXDR();
      const session = createMultisigSession({
        transaction: unsigned,
        networkPassphrase: PASSPHRASE,
        account: multiSignerAccount(),
      });

      const signers = Array.from({ length: MAX_SIGNATURES }, (_, i) =>
        kp(30 + i),
      );
      for (const s of signers) {
        session.addSignedXdr(signedCopy(unsigned, s));
      }
      expect(session.transaction.signatures).toHaveLength(MAX_SIGNATURES);

      // Re-adding an already-present signature at the cap is a no-op and succeeds.
      expect(() =>
        session.addSignedXdr(signedCopy(unsigned, signers[0])),
      ).not.toThrow();
      expect(session.transaction.signatures).toHaveLength(MAX_SIGNATURES);

      // Adding a 21st unique signature throws MultisigError and leaves signatures intact.
      const extraSigner = kp(99);
      expect(() =>
        session.addSignedXdr(signedCopy(unsigned, extraSigner)),
      ).toThrow(MultisigError);
      expect(session.transaction.signatures).toHaveLength(MAX_SIGNATURES);

      // signWith and addSignature also enforce the 20-signature cap.
      expect(() => session.signWith(extraSigner)).toThrow(MultisigError);
      const rawSig = extraSigner
        .sign(session.transaction.hash())
        .toString("base64");
      expect(() =>
        session.addSignature(extraSigner.publicKey(), rawSig),
      ).toThrow(MultisigError);
    });
  });
});
