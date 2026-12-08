import test from 'node:test';
import assert from 'node:assert/strict';
import { sortByGodownStock } from '../src/inventory-utils.js';

test('Godown stock sorting shows highest available quantity first', () => {
  const products = [{ id: 'low' }, { id: 'high' }, { id: 'medium' }];
  const balances = [
    { product_id: 'low', location: 'godown', quantity: 3 },
    { product_id: 'high', location: 'godown', quantity: 90 },
    { product_id: 'medium', location: 'godown', quantity: 24 }
  ];
  assert.deepEqual(sortByGodownStock(products, balances).map((p) => p.id), ['high', 'medium', 'low']);
});

test('products with zero Godown stock appear below stocked products', () => {
  const products = [{ id: 'zero' }, { id: 'stocked' }];
  const balances = [{ product_id: 'stocked', location: 'godown', quantity: 1 }];
  assert.deepEqual(sortByGodownStock(products, balances).map((p) => p.id), ['stocked', 'zero']);
});

test('sorting uses Godown balances only and does not mutate the source array', () => {
  const products = [{ id: 'a' }, { id: 'b' }];
  const original = [...products];
  const balances = [
    { product_id: 'a', location: 'godown', quantity: 5 },
    { product_id: 'b', location: 'godown', quantity: 2 },
    { product_id: 'b', location: 'fridge', quantity: 999 }
  ];
  assert.deepEqual(sortByGodownStock(products, balances).map((p) => p.id), ['a', 'b']);
  assert.deepEqual(products, original);
});
