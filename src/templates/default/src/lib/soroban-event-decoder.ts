import { Address, xdr } from '@stellar/stellar-sdk';

export type SorobanPrimitive = string | number | bigint | boolean | null | Uint8Array;
export interface SorobanValueArray extends Array<SorobanValue> {}
export interface SorobanValueMap extends Record<string, SorobanValue> {}
export type SorobanValue = SorobanPrimitive | SorobanValueArray | SorobanValueMap;

/** Decode one topic or event value returned by Soroban RPC (base64 XDR). */
export function decodeSorobanValue<T extends SorobanValue = SorobanValue>(encoded: string): T {
  return decodeScVal(xdr.ScVal.fromXDR(encoded, 'base64')) as T;
}

/** Decode all event topics and the event data into ordinary typed values. */
export function decodeSorobanEvent<T extends SorobanValue = SorobanValue>(event: {
  topic: string[];
  value: string;
}): { topics: T[]; value: T } {
  return {
    topics: event.topic.map((topic) => decodeSorobanValue<T>(topic)),
    value: decodeSorobanValue<T>(event.value),
  };
}

function decodeScVal(value: xdr.ScVal): SorobanValue {
  switch (value.switch().name) {
    case 'scvVoid': return null;
    case 'scvBool': return value.b();
    case 'scvU32': return value.u32();
    case 'scvI32': return value.i32();
    case 'scvU64': return BigInt(value.u64().toString());
    case 'scvI64': return BigInt(value.i64().toString());
    case 'scvU128': return decodeU128(value.u128());
    case 'scvI128': return decodeI128(value.i128());
    case 'scvU256': return decodeU256(value.u256());
    case 'scvI256': return decodeI256(value.i256());
    case 'scvString': return value.str().toString();
    case 'scvSymbol': return value.sym().toString();
    case 'scvBytes': return new Uint8Array(value.bytes());
    case 'scvAddress': return Address.fromScVal(value).toString();
    case 'scvVec': return (value.vec() ?? []).map(decodeScVal);
    case 'scvMap': return Object.fromEntries((value.map() ?? []).map((entry) => {
      const keyVal = decodeScVal(entry.key());
      let keyStr = keyVal.toString();
      // Prefix non-string keys to avoid collisions (e.g., numeric bigint "1" vs string "1")
      if (typeof keyVal !== 'string') {
        keyStr = `${keyVal}_${typeof keyVal}`;
      }
      return [keyStr, decodeScVal(entry.val())];
    }));
    case 'scvTimepoint': case 'scvDuration': return BigInt(value.u64().toString());
    case 'scvLedgerKeyContractInstance': return 'contract-instance';
    default: throw new Error(`Unsupported Soroban value type: ${value.switch().name}`);
  }
}

/** Decode u128 from hi and lo uint64 parts (big-endian). */
function decodeU128(parts: xdr.UInt128Parts): bigint {
  const hi = BigInt(parts.hi().toString());
  const lo = BigInt(parts.lo().toString());
  return (hi << 64n) | lo;
}

/** Decode i128 from hi and lo int64 parts (big-endian, two's complement). */
function decodeI128(parts: xdr.Int128Parts): bigint {
  const hi = BigInt(parts.hi().toString());
  const lo = BigInt(parts.lo().toString());
  // Treat hi as a signed 64-bit and lo as unsigned 64-bit
  // If hi is negative, it means we're in the negative half of the i128 range
  if (hi < 0n) {
    // For negative numbers, combine as: hi (which has sign extension) shifted | lo
    return (hi << 64n) | lo;
  }
  // For positive numbers
  return (hi << 64n) | lo;
}

/** Decode u256 from hi and lo uint128 parts (big-endian). */
function decodeU256(parts: xdr.UInt256Parts): bigint {
  const hi = decodeU128(parts.hi());
  const lo = decodeU128(parts.lo());
  return (hi << 128n) | lo;
}

/** Decode i256 from hi and lo int128 parts (big-endian, two's complement). */
function decodeI256(parts: xdr.Int256Parts): bigint {
  const hi = decodeI128(parts.hi());
  const lo = decodeU128(parts.lo());
  // If hi is negative, we're in the negative half of i256
  if (hi < 0n) {
    return (hi << 128n) | lo;
  }
  return (hi << 128n) | lo;
}
