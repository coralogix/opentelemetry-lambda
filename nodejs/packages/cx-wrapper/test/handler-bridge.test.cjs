const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');

const bridge = pathToFileURL(join(__dirname, '..', 'handler-bridge.mjs')).href;

function readHandlerMetadata(file, source) {
  const taskRoot = mkdtempSync(join(tmpdir(), 'cx-wrapper-bridge-'));
  try {
    writeFileSync(join(taskRoot, file), source);
    const result = spawnSync(process.execPath, [
      '--experimental-require-module',
      '--input-type=module',
      '--eval',
      `const { handler } = await import(${JSON.stringify(bridge)});
       console.log(JSON.stringify({
         streaming: handler[Symbol.for('aws.lambda.runtime.handler.streaming')],
         highWaterMark: handler[Symbol.for('aws.lambda.runtime.handler.streaming.highWaterMark')],
       }));`,
    ], {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        LAMBDA_TASK_ROOT: taskRoot,
        CX_ORIGINAL_HANDLER: 'app.handler',
        OTEL_INSTRUMENTATION_COMMON_DEFAULT_ENABLED: 'false',
        OTEL_LOG_LEVEL: 'none',
        OTEL_WARM_UP_EXPORTER: 'false',
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  } finally {
    rmSync(taskRoot, { recursive: true, force: true });
  }
}

test('the bootstrap awaits an ES module before exposing streaming metadata', () => {
  const metadata = readHandlerMetadata('app.mjs', `
    await new Promise(resolve => setImmediate(resolve));
    export function handler() {}
    handler[Symbol.for('aws.lambda.runtime.handler.streaming')] = 'response';
    handler[Symbol.for('aws.lambda.runtime.handler.streaming.highWaterMark')] = 65536;
  `);
  assert.deepEqual(metadata, { streaming: 'response', highWaterMark: 65536 });
});

test('the bootstrap exposes a buffered CommonJS handler without streaming metadata', () => {
  const metadata = readHandlerMetadata('app.js', 'exports.handler = () => "ok";');
  assert.deepEqual(metadata, {});
});
