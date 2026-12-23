import { useState, useCallback, useMemo } from "react";
import { rpc, TransactionBuilder, Networks, Keypair, xdr, Address, Contract, Account, StrKey, } from "@stellar/stellar-sdk";

/**
 * Validates that a string is a well-formed Soroban contract ID
 * (a StrKey-encoded contract address, e.g. "C...", 56 characters).
 * @param {string} contractId - The contract ID string to validate
 * @returns {boolean} true if the contract ID is valid, false otherwise
 */
export function isValidContractId(contractId) {
    if (!contractId || typeof contractId !== "string" || contractId.trim().length === 0) {
        return false;
    }
    return StrKey.isValidContract(contractId.trim());
}
/**
 * Custom React hook for interacting with Soroban smart contracts
 *
 * This hook provides a safe and typed abstraction to call contract functions
 * and build invoke transactions for submission. It supports read-only queries
 * via simulateTransaction and transaction building for contract invocations.
 *
 * @param opts - Configuration options including contractId, RPC URL, and network
 * @returns Object with contract interaction methods and state
 *
 * @example
 * ```tsx
 * function MyComponent() {
 *   const { callFunction, buildInvokeXDR, submitInvokeWithSecret, loading, error } =
 *     useSorobanContract({
 *       contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQAHHXK3AWCM',
 *       network: 'TESTNET'
 *     });
 *
 *   const handleReadContract = async () => {
 *     try {
 *       const result = await callFunction('get_balance', ['GABC...']);
 *       console.log('Contract result:', result);
 *     } catch (err) {
 *       console.error('Contract call failed:', err);
 *     }
 *   };
 *
 *   return (
 *     <div>
 *       <button onClick={handleReadContract} disabled={loading}>
 *         Read Contract {loading && '(Loading...)'}
 *       </button>
 *       {error && <p>Error: {error.message}</p>}
 *     </div>
 *   );
 * }
 * ```
 *
 * @security
 * ⚠️ SECURITY WARNING: The submitInvokeWithSecret method is for DEVELOPMENT ONLY.
 * Never store secret keys in production code. In production, use a secure wallet
 * adapter for transaction signing to protect user funds and data.
 */
export function useSorobanContract(opts) {
    const { contractId, sorobanRpc = "https://soroban-testnet.stellar.org", network = "TESTNET", } = opts;
    const invalidContractIdError = useMemo(() => {
        if (isValidContractId(contractId)) {
            return null;
        }
        return new Error(`Invalid Soroban contract ID: "${contractId}". Must be a valid StrKey-encoded contract address (56 characters, starting with "C"). Did you forget to set your contract ID in .env.local?`);
    }, [contractId]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    // Get network passphrase based on network selection
    const networkPassphrase = network === "TESTNET" ? Networks.TESTNET : Networks.PUBLIC;
    // Initialize Soroban RPC client using useMemo to prevent recreation on every render
    const rpcServer = useMemo(() => new rpc.Server(sorobanRpc), [sorobanRpc]);
    /**
     * Convert JavaScript values to Stellar XDR values for contract calls
     */
    const toXdrValue = useCallback((value) => {
        if (typeof value === "string") {
            return xdr.ScVal.scvString(value);
        }
        else if (typeof value === "number") {
            return xdr.ScVal.scvI32(value);
        }
        else if (typeof value === "boolean") {
            return xdr.ScVal.scvBool(value);
        }
        else if (value instanceof Address) {
            return value.toScVal();
        }
        else if (value && typeof value === "object" && "_address" in value) {
            // Handle Address objects
            return value.toScVal();
        }
        else if (Array.isArray(value)) {
            return xdr.ScVal.scvVec(value.map(toXdrValue));
        }
        else if (value && typeof value === "object") {
            // Handle objects by converting to map
            const entries = Object.entries(value).map(([key, val]) => new xdr.ScMapEntry({
                key: toXdrValue(key),
                val: toXdrValue(val),
            }));
            return xdr.ScVal.scvMap(entries);
        }
        // Default to string representation
        return xdr.ScVal.scvString(String(value));
    }, []);
    /**
     * Convert Stellar XDR values back to JavaScript values
     */
    const fromXdrValue = useCallback((scVal) => {
        switch (scVal.switch()) {
            case xdr.ScValType.scvBool():
                return scVal.b();
            case xdr.ScValType.scvI32():
                return scVal.i32();
            case xdr.ScValType.scvI64():
                return scVal.i64().toString();
            case xdr.ScValType.scvU32():
                return scVal.u32();
            case xdr.ScValType.scvU64():
                return scVal.u64().toString();
            case xdr.ScValType.scvString():
                return scVal.str().toString();
            case xdr.ScValType.scvBytes():
                return scVal.bytes();
            case xdr.ScValType.scvVec():
                return scVal.vec()?.map(fromXdrValue) || [];
            case xdr.ScValType.scvMap():
                const map = scVal.map();
                const result = {};
                if (map) {
                    for (let i = 0; i < map.length; i++) {
                        const entry = map[i];
                        const key = fromXdrValue(entry.key());
                        const val = fromXdrValue(entry.val());
                        result[String(key)] = val;
                    }
                }
                return result;
            case xdr.ScValType.scvAddress():
                return scVal.address().toString();
            default:
                return scVal.toString();
        }
    }, []);
    /**
     * Call a contract function in read-only mode (simulate)
     * This method uses the Soroban RPC simulateTransaction endpoint to execute
     * contract functions without submitting transactions to the network.
     *
     * @param name - The name of the contract function to call
     * @param args - Array of arguments to pass to the function
     * @returns Promise resolving to the function result
     */
    const callFunction = useCallback(async (name, args = []) => {
        if (invalidContractIdError) {
            setError(invalidContractIdError);
            throw invalidContractIdError;
        }
        setLoading(true);
        setError(null);
        try {
            // Create a dummy account for simulation (doesn't need to exist)
            const dummyKeypair = Keypair.random();
            const dummyAccount = new Account(dummyKeypair.publicKey(), "0");
            // Build the contract invocation operation
            const contract = new Contract(contractId);
            const operation = contract.call(name, ...args.map(toXdrValue));
            // Build transaction for simulation
            const txBuilder = new TransactionBuilder(dummyAccount, {
                fee: "100",
                networkPassphrase,
            })
                .addOperation(operation)
                .setTimeout(30);
            const transaction = txBuilder.build();
            // Simulate the transaction
            const simulation = await rpcServer.simulateTransaction(transaction);

            if ("error" in simulation && simulation.error) {
                const errMessage = typeof simulation.error === "string" 
                    ? simulation.error 
                    : JSON.stringify(simulation.error);
                const simErr = new Error(`Simulation error: ${errMessage}`);
                setError(simErr);
                throw simErr;
            }

            if ("restorePreamble" in simulation && simulation.restorePreamble) {
                const preamble = simulation.restorePreamble;
                const restoreErr = new Error(`Footprint expired; restore transaction required. Min resource fee: ${preamble?.minResourceFee ?? "100"}`);
                setError(restoreErr);
                return {
                    requiresRestore: true,
                    restorePreamble: preamble,
                    transactionData: simulation.transactionData,
                };
            }

            if ("result" in simulation && simulation.result?.retval) {
                setError(null);
                return fromXdrValue(simulation.result.retval);
            }
            setError(null);
            return null;
        }
        catch (err) {
            const error = err;
            setError(error);
            throw error;
        }
        finally {
            setLoading(false);
        }
    }, [contractId, invalidContractIdError, networkPassphrase, rpcServer, toXdrValue, fromXdrValue]);
    /**
     * Simulate a contract call and return the decoded result **plus** fee
     * information — without submitting the transaction to the network.
     *
     * Use this to display a preview panel before the user confirms and submits.
     *
     * @param {string} name - The name of the contract function to simulate
     * @param {Array} args - Array of arguments to pass to the function
     * @returns {Promise<{result: unknown, minResourceFee: string, latestLedger: number}>}
     *
     * @example
     * ```js
     * const preview = await simulateContractCall('transfer', ['GABC...', 1000]);
     * console.log('Estimated fee:', preview.minResourceFee, 'stroops');
     * console.log('Return value:', preview.result);
     * ```
     */
    const simulateContractCall = useCallback(async (name, args = []) => {
        if (invalidContractIdError) {
            setError(invalidContractIdError);
            throw invalidContractIdError;
        }
        setLoading(true);
        setError(null);
        try {
            const dummyKeypair = Keypair.random();
            const dummyAccount = new Account(dummyKeypair.publicKey(), "0");
            const contract = new Contract(contractId);
            const operation = contract.call(name, ...args.map(toXdrValue));
            const txBuilder = new TransactionBuilder(dummyAccount, {
                fee: "100",
                networkPassphrase,
            })
                .addOperation(operation)
                .setTimeout(30);
            const transaction = txBuilder.build();
            const simulation = await rpcServer.simulateTransaction(transaction);
            if ("error" in simulation && simulation.error) {
                throw new Error(`Simulation failed: ${simulation.error}`);
            }
            const decodedResult =
                "result" in simulation && simulation.result?.retval
                    ? fromXdrValue(simulation.result.retval)
                    : null;
            const minResourceFee =
                "minResourceFee" in simulation
                    ? String(simulation.minResourceFee)
                    : "0";
            const latestLedger =
                "latestLedger" in simulation
                    ? Number(simulation.latestLedger)
                    : 0;
            setError(null);
            return { result: decodedResult, minResourceFee, latestLedger };
        }
        catch (err) {
            const error = err;
            setError(error);
            throw error;
        }
        finally {
            setLoading(false);
        }
    }, [contractId, invalidContractIdError, networkPassphrase, rpcServer, toXdrValue, fromXdrValue]);
    /**
     * Build an unsigned contract invocation XDR
     * This method creates a transaction XDR that can be signed and submitted later.
     *
     * @param name - The name of the contract function to invoke
     * @param args - Array of arguments to pass to the function
     * @returns Promise resolving to the unsigned XDR string
     */
    const buildInvokeXDR = useCallback(async (name, args = []) => {
        if (invalidContractIdError) {
            setError(invalidContractIdError);
            throw invalidContractIdError;
        }
        setLoading(true);
        setError(null);
        try {
            // Create a dummy account for building (will be replaced by actual signer)
            const dummyKeypair = Keypair.random();
            const dummyAccount = new Account(dummyKeypair.publicKey(), "0");
            // Build the contract invocation operation
            const contract = new Contract(contractId);
            const operation = contract.call(name, ...args.map(toXdrValue));
            // Build transaction
            const txBuilder = new TransactionBuilder(dummyAccount, {
                fee: "100",
                networkPassphrase,
            })
                .addOperation(operation)
                .setTimeout(30);
            const transaction = txBuilder.build();
            const xdrResult = transaction.toXDR();
            setError(null);
            return xdrResult;
        }
        catch (err) {
            const error = err;
            setError(error);
            throw error;
        }
        finally {
            setLoading(false);
        }
    }, [contractId, invalidContractIdError, networkPassphrase, toXdrValue]);
    /**
     * Submit a signed contract invocation transaction
     *
     * ⚠️ SECURITY WARNING: This method is for DEVELOPMENT ONLY.
     * Never use this in production with real secret keys. Always use a secure
     * wallet adapter for transaction signing in production environments.
     *
     * @param xdr - The signed transaction XDR
     * @param secret - The secret key for signing (DEV-ONLY)
     * @returns Promise resolving to the transaction result
     */
    const submitInvokeWithSecret = useCallback(async (xdr, secret) => {
        setLoading(true);
        setError(null);
        try {
            // Parse the transaction from XDR
            const transaction = TransactionBuilder.fromXDR(xdr, networkPassphrase);
            // Sign with the provided secret key (DEV-ONLY)
            const keypair = Keypair.fromSecret(secret);
            transaction.sign(keypair);
            const result = await rpcServer.sendTransaction(transaction);
            setError(null);
            return result;
        }
        catch (err) {
            const error = err;
            setError(error);
            throw error;
        }
        finally {
            setLoading(false);
        }
    }, [networkPassphrase, rpcServer]);
    return {
        callFunction,
        simulateContractCall,
        buildInvokeXDR,
        submitInvokeWithSecret,
        loading,
        error: invalidContractIdError ?? error,
        isConfigured: invalidContractIdError === null,
    };
}
