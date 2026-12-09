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


import { calculateGodownValuation, getGodownLowStockCases } from '../src/inventory-utils.js';

test('Godown valuation calculates full cases, loose units and financial values per product', () => {
  const products = [
    { id: 'a', name: 'Beer A', case_capacity: 24, purchase_cost: 100, selling_price: 130 },
    { id: 'b', name: 'Beer B', case_capacity: 12, purchase_cost: 150, selling_price: 180 }
  ];
  const balances = [
    { product_id: 'a', location: 'godown', quantity: 49 },
    { product_id: 'b', location: 'godown', quantity: 11 },
    { product_id: 'a', location: 'fridge', quantity: 500 }
  ];
  const report = calculateGodownValuation(products, balances);
  assert.equal(report.totalCases, 2);
  assert.equal(report.totalLooseUnits, 12);
  assert.equal(report.totalUnits, 60);
  assert.equal(report.purchaseValue, 6550);
  assert.equal(report.potentialSellingValue, 8350);
  assert.equal(report.expectedProfit, 1800);
  assert.equal(report.marginPercent, (1800 / 8350) * 100);
  assert.deepEqual(report.rows.map((row) => [row.cases, row.looseUnits]), [[2, 1], [0, 11]]);
});

test('Godown valuation excludes inactive products and never includes Fridge quantities', () => {
  const report = calculateGodownValuation([
    { id: 'active', is_active: true, case_capacity: 10, purchase_cost: 10, selling_price: 15 },
    { id: 'inactive', is_active: false, case_capacity: 10, purchase_cost: 20, selling_price: 30 }
  ], [
    { product_id: 'active', location: 'godown', quantity: 12 },
    { product_id: 'active', location: 'fridge', quantity: 900 },
    { product_id: 'inactive', location: 'godown', quantity: 100 }
  ]);
  assert.equal(report.totalUnits, 12);
  assert.equal(report.totalCases, 1);
  assert.equal(report.purchaseValue, 120);
  assert.equal(report.potentialSellingValue, 180);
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
