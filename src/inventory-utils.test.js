import test from 'node:test';
import assert from 'node:assert/strict';
import { getCaseBreakdown, getGodownLowStockCases, sortByGodownStock } from './inventory-utils.js';

test('650 ml cases convert at 12 bottles per case', () => {
  assert.deepEqual(getCaseBreakdown(36, 12), { cases: 3, loose: 0 });
  assert.deepEqual(getCaseBreakdown(38, 12), { cases: 3, loose: 2 });
});

test('500 ml cases convert at 24 bottles per case', () => {
  assert.deepEqual(getCaseBreakdown(72, 24), { cases: 3, loose: 0 });
  assert.deepEqual(getCaseBreakdown(74, 24), { cases: 3, loose: 2 });
});

test('180 ml packs convert at 48 packs per case', () => {
  assert.deepEqual(getCaseBreakdown(144, 48), { cases: 3, loose: 0 });
  assert.deepEqual(getCaseBreakdown(145, 48), { cases: 3, loose: 1 });
});

test('negative and invalid quantities never display as negative stock', () => {
  assert.deepEqual(getCaseBreakdown(-8, 24), { cases: 0, loose: 0 });
  assert.deepEqual(getCaseBreakdown('not-a-number', 24), { cases: 0, loose: 0 });
});

test('invalid case capacity falls back to one whole unit', () => {
  assert.deepEqual(getCaseBreakdown(5, 0), { cases: 5, loose: 0 });
});

test('Godown low-stock reminders use only Godown balances and full cases', () => {
  const products = [
    { id: 'a', name: '650 ml', case_capacity: 12, godown_low_stock: 24, is_active: true },
    { id: 'b', name: '500 ml', case_capacity: 24, godown_low_stock: 24, is_active: true }
  ];
  const balances = [
    { product_id: 'a', location: 'godown', quantity: 23 },
    { product_id: 'a', location: 'fridge', quantity: 0 },
    { product_id: 'b', location: 'godown', quantity: 48 }
  ];
  const rows = getGodownLowStockCases(products, balances);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].product.id, 'a');
  assert.equal(rows[0].currentCases, 1);
  assert.equal(rows[0].thresholdCases, 2);
});

test('disabled products and disabled reminders are excluded from Godown reminders', () => {
  const products = [
    { id: 'a', case_capacity: 12, godown_low_stock: 12, is_active: false },
    { id: 'b', case_capacity: 12, godown_low_stock: 12, low_stock_reminder_enabled: false }
  ];
  const balances = [
    { product_id: 'a', location: 'godown', quantity: 0 },
    { product_id: 'b', location: 'godown', quantity: 0 }
  ];
  assert.deepEqual(getGodownLowStockCases(products, balances), []);
});

test('Godown products sort by available full cases, not loose units alone', () => {
  const products = [{ id: 'a', case_capacity: 12 }, { id: 'b', case_capacity: 24 }];
  const balances = [
    { product_id: 'a', location: 'godown', quantity: 24 },
    { product_id: 'b', location: 'godown', quantity: 72 }
  ];
  assert.deepEqual(sortByGodownStock(products, balances).map(p => p.id), ['b', 'a']);
});
