import {
  exportTransactionsToCSV,
  generateTransactionsCSV,
} from "../../src/templates/default/src/components/TransactionList";
import type { OperationItem } from "../../src/templates/default/src/hooks/useTransactionHistory";

describe("TransactionList CSV Export", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalCreateObjectURL = Object.getOwnPropertyDescriptor(
    URL,
    "createObjectURL",
  );
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(
    URL,
    "revokeObjectURL",
  );
  const createObjectURL = jest.fn(() => "blob:transactions");
  let mockLink: {
    style: { visibility: string };
    parentNode: object | null;
    setAttribute: jest.Mock;
    click: jest.Mock;
  };
  let mockBody: {
    appendChild: jest.Mock;
    removeChild: jest.Mock;
  };

  beforeEach(() => {
    mockLink = {
      style: { visibility: "" },
      parentNode: null,
      setAttribute: jest.fn(),
      click: jest.fn(),
    };
    mockBody = {
      appendChild: jest.fn((link: typeof mockLink) => {
        link.parentNode = mockBody;
        return link;
      }),
      removeChild: jest.fn((link: typeof mockLink) => {
        link.parentNode = null;
        return link;
      }),
    };

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {},
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        body: mockBody,
        createElement: jest.fn(() => mockLink),
      },
    });
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: jest.fn(),
    });
    createObjectURL.mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalWindow) {
      Object.defineProperty(globalThis, "window", originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
    if (originalDocument) {
      Object.defineProperty(globalThis, "document", originalDocument);
    } else {
      Reflect.deleteProperty(globalThis, "document");
    }
    if (originalCreateObjectURL) {
      Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
    } else {
      Reflect.deleteProperty(URL, "createObjectURL");
    }
    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
    } else {
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  const mockOperations: OperationItem[] = [
    {
      id: "op-1",
      type: "payment",
      created_at: "2026-09-26T10:00:00Z",
      source_account:
        "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H",
      paging_token: "100",
      transaction_successful: true,
      from: "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H",
      to: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      amount: "100.5000000",
      asset_type: "native",
      transaction_hash: "hash_1234567890",
    } as unknown as OperationItem,
    {
      id: "op-2",
      type: "payment",
      created_at: "2026-09-26T10:30:00Z",
      source_account:
        "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      paging_token: "101",
      transaction_successful: false,
      from: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      to: "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H",
      amount: "50.0000000",
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      asset_issuer: "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H",
      transaction_hash: "hash_0987654321",
    } as unknown as OperationItem,
  ];

  it("generates correct CSV headers and row structure", () => {
    const csv = generateTransactionsCSV(mockOperations);
    const lines = csv.split("\n");

    expect(lines[0]).toBe(
      "id,type,created_at,amount,asset,from,to,transaction_hash,status",
    );
    expect(lines.length).toBe(3);

    expect(lines[1]).toContain('"op-1"');
    expect(lines[1]).toContain('"payment"');
    expect(lines[1]).toContain('"100.5000000"');
    expect(lines[1]).toContain('"XLM"');
    expect(lines[1]).toContain('"Success"');

    expect(lines[2]).toContain('"op-2"');
    expect(lines[2]).toContain(
      '"USDC:GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H"',
    );
    expect(lines[2]).toContain('"Failed"');
  });

  it("neutralizes formula-leading characters in every exported field", () => {
    const unsafeOperation = {
      ...mockOperations[0],
      id: "=1+1",
      type: "+1+1",
      created_at: "-1+1",
      amount: "@SUM(1)",
      asset_type: "credit_alphanum4",
      asset_code: "=1+1",
      asset_issuer: "GISSUER",
      from: "-1+1",
      to: "@1+1",
      transaction_hash: "+1+1",
    } as unknown as OperationItem;

    const row = generateTransactionsCSV([unsafeOperation]).split("\n")[1];

    expect(row).toContain("\"'=1+1\"");
    expect(row).toContain("\"'+1+1\"");
    expect(row).toContain("\"'-1+1\"");
    expect(row).toContain("\"'@SUM(1)\"");
    expect(row).toContain("\"'=1+1:GISSUER\"");
    expect(row).toContain("\"'@1+1\"");
  });

  it("returns header only for empty operations list", () => {
    const csv = generateTransactionsCSV([]);
    expect(csv).toBe(
      "id,type,created_at,amount,asset,from,to,transaction_hash,status",
    );
  });

  it("downloads the CSV and revokes its object URL", () => {
    exportTransactionsToCSV(mockOperations);

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(mockLink.click).toHaveBeenCalledTimes(1);
    expect(mockBody.removeChild).toHaveBeenCalledWith(mockLink);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:transactions");
  });

  it("revokes its object URL if the download click fails", () => {
    mockLink.click.mockImplementation(() => {
      throw new Error("Download failed");
    });

    expect(() => exportTransactionsToCSV(mockOperations)).toThrow(
      "Download failed",
    );
    expect(mockBody.removeChild).toHaveBeenCalledWith(mockLink);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:transactions");
  });

  it("does not create an object URL when there are no transactions", () => {
    exportTransactionsToCSV([]);

    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
