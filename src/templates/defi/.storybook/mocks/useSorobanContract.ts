export function isValidContractId(contractId: string): boolean {
  if (!contractId || typeof contractId !== "string") return false;
  const trimmed = contractId.trim();
  return trimmed.length === 56 && trimmed.startsWith("C");
}

export function useSorobanContract(_opts: unknown) {
  return {
    callFunction: async () => 0,
    buildInvokeXDR: async () => "",
    submitInvokeWithSecret: async () => ({}),
    loading: false,
    error: null,
    isConfigured: true,
  };
}
