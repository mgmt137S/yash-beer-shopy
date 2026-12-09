import test from 'node:test';
import assert from 'node:assert/strict';
import { sortByGodownStock, getGodownLowStockCases } from '../src/inventory-utils.js';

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


test('Dashboard low-stock helper compares full Godown cases only', () => {
  const products = [
    { id: 'low', case_capacity: 24, godown_low_stock: 48 },
    { id: 'okay', case_capacity: 24, godown_low_stock: 24 },
    { id: 'disabled', case_capacity: 12, godown_low_stock: 12, low_stock_reminder_enabled: false }
  ];
  const balances = [
    { product_id: 'low', location: 'godown', quantity: 47 },
    { product_id: 'low', location: 'fridge', quantity: 0 },
    { product_id: 'okay', location: 'godown', quantity: 48 },
    { product_id: 'disabled', location: 'godown', quantity: 0 }
  ];
  const low = getGodownLowStockCases(products, balances);
  assert.equal(low.length, 1);
  assert.equal(low[0].product.id, 'low');
  assert.equal(low[0].currentCases, 1);
  assert.equal(low[0].thresholdCases, 2);
});


test('A partial-case Godown low-stock threshold rounds up to one full case', () => {
  const rows = getGodownLowStockCases([
    { id: 'a', case_capacity: 24, godown_low_stock: 12 }
  ], [{ product_id: 'a', location: 'godown', quantity: 23 }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].thresholdCases, 1);
  assert.equal(rows[0].currentCases, 0);
});
