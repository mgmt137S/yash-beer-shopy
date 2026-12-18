import test from 'node:test';
import assert from 'node:assert/strict';
import { isConfirmedBarcodeSale, resolveSaleProduct } from '../src/sale-utils.js';

test('only a server-confirmed completed sale with an id and amount is accepted', () => {
  assert.equal(isConfirmedBarcodeSale({ status: 'completed', sale_id: 'sale-1', amount: 215 }), true);
  assert.equal(isConfirmedBarcodeSale({ status: 'completed', duplicate: true, sale_id: 'sale-1', amount: '215.00' }), true);
  assert.equal(isConfirmedBarcodeSale({ status: 'pending', sale_id: 'sale-1', amount: 215 }), false);
  assert.equal(isConfirmedBarcodeSale({ status: 'completed', amount: 215 }), false);
  assert.equal(isConfirmedBarcodeSale({ status: 'completed', sale_id: 'sale-1', amount: 'not-a-number' }), false);
});

test('latest sale resolves its exact product by id, including joined inactive product data', () => {
  const joined = { id: 'beer-2', name: 'Tuborg 500ml', image_url: 'https://example.invalid/tuborg.png' };
  assert.deepEqual(resolveSaleProduct({ product_id: 'beer-2', products: joined }, []), joined);
  assert.deepEqual(resolveSaleProduct({ product_id: 'beer-2', products: [joined] }, []), joined);
  const active = { id: 'beer-2', name: 'Current catalog name', image_url: 'https://example.invalid/current.png' };
  assert.deepEqual(resolveSaleProduct({ product_id: 'beer-2', products: joined }, [active]), active);
  assert.equal(resolveSaleProduct({ product_id: 'beer-3', products: joined }, []), null);
});

test('latest sale can recover joined product image when product_id is absent', () => {
  const joined = { id: 'beer-4', name: 'Carlsberg 650ml', image_url: 'https://example.invalid/carlsberg.png' };
  assert.deepEqual(resolveSaleProduct({ products: [joined] }, []), joined);
});

test('latest sale can recover product details from a saved product snapshot', () => {
  const snapshot = { id: 'beer-5', name: 'Budweiser 500ml', image_url: 'https://example.invalid/bud.png' };
  assert.deepEqual(resolveSaleProduct({ product_snapshot: snapshot }, []), snapshot);
});
