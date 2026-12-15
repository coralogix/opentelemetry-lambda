import { types } from 'node:util';

const bufferToJSON = Object.getOwnPropertyDescriptor(Buffer.prototype, 'toJSON')?.value;
const bufferSubarray = Buffer.prototype.subarray;

export const logLevel = process.env.OTEL_LOG_LEVEL;
  
export const OtelAttributes = {
    RPC_REQUEST_PAYLOAD: 'rpc.request.payload',
    RPC_RESPONSE_PAYLOAD: 'rpc.response.payload',
    DB_RESPONSE: 'db.response',
  };
  
export const parseIntEnvvar = (envName: string): number | undefined => {
    const envVar = process.env?.[envName];
    if (envVar === undefined) return undefined;
    const numericEnvvar = parseInt(envVar);
    if (isNaN(numericEnvvar)) return undefined;
    return numericEnvvar;
};

export const parseBooleanEnvvar = (envName: string): boolean | undefined => {
  const envVar = process.env?.[envName];
  if (envVar === undefined) return undefined;
  const lowerCaseEnvVar = envVar.toLowerCase();
  if (lowerCaseEnvVar === 'true' || lowerCaseEnvVar === 't') {
    return true;
  } else if (lowerCaseEnvVar === 'false' || lowerCaseEnvVar === 'f') {
    return false 
  } else {
    return undefined;
  }
};
  
const DEFAULT_OTEL_PAYLOAD_SIZE_LIMIT = 50 * 1024;
export const OTEL_PAYLOAD_SIZE_LIMIT: number =
    parseIntEnvvar('OTEL_PAYLOAD_SIZE_LIMIT') ?? DEFAULT_OTEL_PAYLOAD_SIZE_LIMIT;

export const truncatePayload = (
  payload: string,
  sizeLimit = OTEL_PAYLOAD_SIZE_LIMIT
): string => {
  if (payload.length <= sizeLimit) return payload;
  // Copy the retained code units so a span cannot keep the full serialized payload alive.
  return Buffer.from(payload.substring(0, sizeLimit), 'utf16le').toString('utf16le');
};

export const stringifyAwsSdkRequestPayload = (
  serviceName: string,
  commandName: string,
  commandInput: unknown,
  sizeLimit = OTEL_PAYLOAD_SIZE_LIMIT,
): string | undefined => {
  if (
    serviceName === 'S3' &&
    commandName === 'PutObject' &&
    sizeLimit >= 0 &&
    commandInput !== null &&
    typeof commandInput === 'object' &&
    !types.isProxy(commandInput)
  ) {
    const body = Object.getOwnPropertyDescriptor(commandInput, 'Body');
    if (body && 'value' in body && typeof body.value === 'string' && body.value.length > sizeLimit) {
      // JSON escaping cannot shorten a string. Keep an extra code unit past the
      // visible prefix so a surrogate pair cut here cannot change that prefix.
      return JSON.stringify(commandInput, (_key, value) =>
        typeof value === 'string' && value.length > sizeLimit + 1
          ? value.substring(0, sizeLimit + 1)
          : value,
      );
    }

    if (
      body &&
      body.enumerable &&
      'value' in body &&
      !types.isProxy(body.value) &&
      Buffer.isBuffer(body.value) &&
      (Object.getPrototypeOf(commandInput) === Object.prototype || Object.getPrototypeOf(commandInput) === null) &&
      Object.getPrototypeOf(body.value) === Buffer.prototype &&
      typeof bufferToJSON === 'function' &&
      Object.getOwnPropertyDescriptor(Buffer.prototype, 'toJSON')?.value === bufferToJSON &&
      !('toJSON' in commandInput) &&
      !('toJSON' in Array.prototype) &&
      !Object.prototype.hasOwnProperty.call(body.value, 'length') &&
      !Object.prototype.hasOwnProperty.call(body.value, 'buffer') &&
      !Object.prototype.hasOwnProperty.call(body.value, 'byteOffset') &&
      !Object.prototype.hasOwnProperty.call(body.value, 'toJSON') &&
      body.value.length > sizeLimit
    ) {
      // Keep the fast path limited to flat data objects. Reading an accessor or
      // serializing a nested object could run user code or change JSON behavior.
      const snapshot = Object.create(null) as Record<string, unknown>;
      for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(commandInput))) {
        if (!descriptor.enumerable) continue;
        if (!('value' in descriptor)) return JSON.stringify(commandInput);
        if (key === 'Body') {
          // Every byte needs at least one JSON code unit, so the visible prefix
          // cannot reach the end of this view.
          snapshot[key] = bufferSubarray.call(body.value, 0, Math.floor(sizeLimit) + 1);
        } else {
          const value = descriptor.value;
          if (value !== null && !['string', 'number', 'boolean', 'undefined'].includes(typeof value)) {
            return JSON.stringify(commandInput);
          }
          snapshot[key] = value;
        }
      }
      return JSON.stringify(snapshot);
    }
  }

  return JSON.stringify(commandInput);
};
