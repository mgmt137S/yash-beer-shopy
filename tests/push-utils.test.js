import test from 'node:test';
import assert from 'node:assert/strict';
import { pushSubscriptionMatchesKey } from '../src/push-utils.js';

const bytes = Uint8Array.from([4, 18, 35, 68, 85, 102, 119, 136, 153, 170, 187]);
const publicKey = Buffer.from(bytes).toString('base64url');

test('matches an existing subscription created with the current VAPID public key', () => {
  assert.equal(pushSubscriptionMatchesKey({ options: { applicationServerKey: bytes.buffer } }, publicKey), true);
});

test('accepts a typed-array view and padded base64url key', () => {
  const padded = publicKey + '=';
  assert.equal(pushSubscriptionMatchesKey({ options: { applicationServerKey: bytes } }, padded), true);
});

test('detects a subscription created with a different VAPID key', () => {
  assert.equal(pushSubscriptionMatchesKey({ options: { applicationServerKey: Uint8Array.from([9, 8, 7]).buffer } }, publicKey), false);
});

test('returns false for missing or unsupported subscription key data', () => {
  assert.equal(pushSubscriptionMatchesKey({}, publicKey), false);
  assert.equal(pushSubscriptionMatchesKey({ options: {} }, publicKey), false);
  assert.equal(pushSubscriptionMatchesKey({ options: { applicationServerKey: {} } }, publicKey), false);
  assert.equal(pushSubscriptionMatchesKey({ options: { applicationServerKey: bytes.buffer } }, ''), false);
});
