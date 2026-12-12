import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeScannerPayload } from './scanner-utils.js';

const products = [
  { barcode: '8905002001029', is_active: true },
  { barcode: '8905002051024', is_active: true },
  { barcode: '8902246004663', is_active: true },
  { barcode: '0000000000', is_active: true, barcode_is_placeholder: true },
  { barcode: '1234567890123', is_active: false }
];

test('recognizes one exact catalogue barcode', () => {
  assert.deepEqual(decodeScannerPayload('8905002001029', products), {
    kind: 'matched', raw: '8905002001029', barcodes: ['8905002001029']
  });
});

test('splits an uninterrupted upload of multiple known barcodes', () => {
  assert.deepEqual(decodeScannerPayload('89050020010298905002051024', products), {
    kind: 'matched',
    raw: '89050020010298905002051024',
    barcodes: ['8905002001029', '8905002051024']
  });
});

test('keeps repeated barcodes as separate scans instead of merging them', () => {
  assert.deepEqual(decodeScannerPayload('89050020010298905002001029', products).barcodes, [
    '8905002001029', '8905002001029'
  ]);
});

test('ignores non-losing scanner status messages', () => {
  for (const raw of ['TotalCounters=0', 'BatteryVolume=95%', '%%ALLTIM04', '%%ALL*TIDIS']) {
    assert.equal(decodeScannerPayload(raw, products).kind, 'status');
  }
});

test('does not silently convert an unknown numeric code into a sale', () => {
  assert.deepEqual(decodeScannerPayload('9999999999999', products), {
    kind: 'unknown', raw: '9999999999999', code: '9999999999999'
  });
});

test('removes a configured prefix before catalogue matching', () => {
  assert.deepEqual(decodeScannerPayload('YBS-8905002001029', products, 'YBS-').barcodes, ['8905002001029']);
});

test('does not accept disabled product barcodes', () => {
  assert.equal(decodeScannerPayload('1234567890123', products).kind, 'unknown');
});

test('returns empty for blank input', () => {
  assert.equal(decodeScannerPayload('  ', products).kind, 'empty');
});

test('refuses a stream with more than one possible known-barcode segmentation', () => {
  const ambiguousProducts = [
    { barcode: '12345678', is_active: true },
    { barcode: '90123456', is_active: true },
    { barcode: '1234567890123456', is_active: true }
  ];
  assert.equal(decodeScannerPayload('1234567890123456', ambiguousProducts).kind, 'matched');
  const ambiguous = [
    { barcode: '12345678', is_active: true },
    { barcode: '90123456', is_active: true },
    { barcode: '123456789', is_active: true },
    { barcode: '0123456', is_active: true }
  ];
  assert.equal(decodeScannerPayload('1234567890123456', ambiguous).kind, 'ambiguous');
});

test('strips the known AT-1100LW command token only when followed by a known barcode', () => {
  assert.deepEqual(decodeScannerPayload('%%ALL*TIDIS8905002001029', products), {
    kind: 'matched',
    raw: '%%ALL*TIDIS8905002001029',
    barcodes: ['8905002001029']
  });
  assert.equal(decodeScannerPayload('%%ALL*TIDIS', products).kind, 'status');
  assert.equal(decodeScannerPayload('%%ALL*TIDIS9999999999999', products).kind, 'status');
});
