import test from 'node:test';
import assert from 'node:assert/strict';
import { sortByGodownStock } from '../src/inventory-utils.js';

test('Godown ranking uses whole cases, not individual bottle counts', () => {
  const products = [
    { id: 'bottle-heavy', case_capacity: 24 },
    { id: 'case-heavy', case_capacity: 12 },
    { id: 'zero', case_capacity: 24 }
  ];
  const balances = [
    { product_id: 'bottle-heavy', location: 'godown', quantity: 47 },
    { product_id: 'case-heavy', location: 'godown', quantity: 60 },
    { product_id: 'zero', location: 'godown', quantity: 0 }
  ];
  assert.deepEqual(sortByGodownStock(products, balances).map((p) => p.id), ['case-heavy', 'bottle-heavy', 'zero']);
});

test('sorting ignores fridge balances, retains equal-case order and does not mutate input', () => {
  const products = [{ id: 'a', case_capacity: 12 }, { id: 'b', case_capacity: 24 }];
  const original = [...products];
  const balances = [
    { product_id: 'a', location: 'godown', quantity: 25 },
    { product_id: 'b', location: 'godown', quantity: 49 },
    { product_id: 'a', location: 'fridge', quantity: 999 }
  ];
  assert.deepEqual(sortByGodownStock(products, balances).map((p) => p.id), ['a', 'b']);
  assert.deepEqual(products, original);
});
