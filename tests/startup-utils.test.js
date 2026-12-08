import test from 'node:test';
import assert from 'node:assert/strict';
import { withTimeout, createTimeoutFetch, describeConnectionError } from '../src/startup-utils.js';

test('withTimeout returns the resolved request value', async () => {
 assert.equal(await withTimeout(Promise.resolve('ready'), 100, 'test request'), 'ready');
});

test('withTimeout rejects a request that does not finish', async () => {
 await assert.rejects(withTimeout(new Promise(() => {}), 10, 'shop data'), /shop data timed out/);
});

test('createTimeoutFetch aborts a request that exceeds its deadline', async () => {
 const originalFetch = globalThis.fetch;
 globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
  init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
 });
 try {
  const timedFetch = createTimeoutFetch(10);
  await assert.rejects(timedFetch('https://example.invalid'), /timed out/);
 } finally {
  globalThis.fetch = originalFetch;
 }
});

test('describeConnectionError gives a retryable message for offline and timeout errors', () => {
 assert.match(describeConnectionError(new Error('Failed to fetch')), /Check your internet/);
 assert.match(describeConnectionError(new Error('Request timed out')), /tap Retry/);
 assert.match(describeConnectionError(new Error('Invalid refresh token')), /sign in again/);
});
