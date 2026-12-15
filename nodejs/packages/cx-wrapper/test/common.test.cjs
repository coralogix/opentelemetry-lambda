const assert = require('node:assert/strict');
const { test } = require('node:test');
const { stringifyAwsSdkRequestPayload, truncatePayload } = require('../common.js');

test('truncated payload preserves UTF-16 code units, including a split surrogate pair', () => {
  const payload = 'é🙂tail';
  const expected = payload.substring(0, 2);

  assert.equal(truncatePayload(payload, 2), expected);
  assert.equal(truncatePayload(payload, 2).length, 2);
  assert.equal(truncatePayload(payload, 2).charCodeAt(1), 0xd83d);
});

test('payloads within the limit and zero limit keep existing substring behavior', () => {
  const payload = 'already short';
  assert.equal(truncatePayload(payload, payload.length), payload);
  assert.equal(truncatePayload('nonempty', 0), '');
});

test('large S3 PutObject string bodies keep the exact serialized prefix', () => {
  const prefixLength = JSON.stringify({ Bucket: 'bucket', Key: 'key', Body: '' }).length - 2;
  const limit = prefixLength + 12;
  for (const body of [
    'abcdefghijklmnopqrstuvwxyz'.repeat(6),
    'é漢🙂\"\\tail'.repeat(20),
    '12345678901🙂' + 'tail'.repeat(40),
  ]) {
    const input = { Bucket: 'bucket', Key: 'key', Body: body };
    const full = JSON.stringify(input);
    const bounded = stringifyAwsSdkRequestPayload('S3', 'PutObject', input, limit);
    assert.ok(bounded.length < full.length);
    assert.equal(truncatePayload(bounded, limit), full.substring(0, limit));
  }
});

test('large S3 PutObject Buffer bodies keep the exact serialized prefix without changing input', () => {
  const bodyBytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  const original = Buffer.from(bodyBytes);
  const input = { Bucket: 'bucket', Key: 'key', Body: bodyBytes };
  const full = JSON.stringify(input);
  const limit = full.indexOf('"data":[') + '"data":['.length + 37;
  const bounded = stringifyAwsSdkRequestPayload('S3', 'PutObject', input, limit);

  assert.equal(bounded.substring(0, limit), full.substring(0, limit));
  assert.ok(bounded.length < full.length);
  assert.deepEqual(bodyBytes, original);
  assert.equal(input.Body, bodyBytes);
});

test('Buffer serialization falls back for custom serializers, nested values and accessors', () => {
  const body = Buffer.from([1, 2, 3, 4]);
  const custom = { Body: body, toJSON() { return { custom: true }; } };
  assert.equal(stringifyAwsSdkRequestPayload('S3', 'PutObject', custom, 2), JSON.stringify(custom));

  const customBuffer = Buffer.from(body);
  customBuffer.toJSON = () => ({ custom: true });
  assert.equal(
    stringifyAwsSdkRequestPayload('S3', 'PutObject', { Body: customBuffer }, 2),
    JSON.stringify({ Body: customBuffer }),
  );

  const nested = { Body: body, Metadata: { value: 1 } };
  assert.equal(stringifyAwsSdkRequestPayload('S3', 'PutObject', nested, 2), JSON.stringify(nested));

  let reads = 0;
  const accessor = {
    Body: body,
    get Metadata() {
      reads++;
      return 'value';
    },
  };
  assert.equal(
    stringifyAwsSdkRequestPayload('S3', 'PutObject', accessor, 2),
    JSON.stringify({ Body: body, Metadata: 'value' }),
  );
  assert.equal(reads, 1);
});

test('Buffer serialization respects a custom serializer for its byte array', () => {
  const input = { Body: Buffer.from([1, 2, 3, 4]) };
  const original = Object.getOwnPropertyDescriptor(Array.prototype, 'toJSON');
  Object.defineProperty(Array.prototype, 'toJSON', {
    configurable: true,
    value() { return this.length; },
  });
  try {
    assert.equal(stringifyAwsSdkRequestPayload('S3', 'PutObject', input, 2), JSON.stringify(input));
  } finally {
    if (original) Object.defineProperty(Array.prototype, 'toJSON', original);
    else delete Array.prototype.toJSON;
  }
});

test('bounded serialization preserves JSON errors', () => {
  const cyclic = { Body: 'x'.repeat(20) };
  cyclic.self = cyclic;
  assert.throws(() => stringifyAwsSdkRequestPayload('S3', 'PutObject', cyclic, 4), /circular/i);
  assert.throws(() => stringifyAwsSdkRequestPayload('S3', 'PutObject', { Body: 'x'.repeat(20), value: 1n }, 4), /BigInt/i);
});

test('other operations and non-string or accessor bodies keep normal serialization', () => {
  const body = 'text'.repeat(20);
  assert.equal(
    stringifyAwsSdkRequestPayload('S3', 'CopyObject', { Body: body }, 4),
    JSON.stringify({ Body: body }),
  );
  const typedArray = { Body: Uint8Array.from(Buffer.from(body)) };
  assert.equal(stringifyAwsSdkRequestPayload('S3', 'PutObject', typedArray, 4), JSON.stringify(typedArray));
  const smallBuffer = { Body: Buffer.from('abc') };
  assert.equal(stringifyAwsSdkRequestPayload('S3', 'PutObject', smallBuffer, 4), JSON.stringify(smallBuffer));

  let reads = 0;
  const accessor = {
    get Body() {
      reads++;
      return body;
    },
  };
  assert.equal(
    stringifyAwsSdkRequestPayload('S3', 'PutObject', accessor, 4),
    JSON.stringify({ Body: body }),
  );
  assert.equal(reads, 1);
});
