import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSupplierBill, calculatePurchaseCosts, validateSupplierPurchase, matchSupplierProduct, moneyToNumber } from '../src/purchase-utils.js';

const products = [
  { id: 'hay-500', name: 'Haywards 2000 500ml', brand: 'Haywards 2000', size_ml: 500, case_capacity: 24 },
  { id: 'hay-650', name: 'Haywards 2000 650ml', brand: 'Haywards 2000', size_ml: 650, case_capacity: 12 },
  { id: 'tub-500', name: 'Tuborg 500ml', brand: 'Tuborg', size_ml: 500, case_capacity: 24 }
];

test('tax invoice parser reads sample-style supplier, invoice, date, cases, rate and amount', () => {
  const text = [
    'TAX INVOICE',
    'KRESCENT SOFT-SKILLS PVT LTD',
    'YAVATMAL',
    'YASH BEER SHOP DARWAH',
    'Inv No : B-2863',
    'Date : 12-12-2026',
    'HAYWARDS 2000 STRONG CAN BEER 1309 11/26 500ml 0 125 2770 83100',
    'Handling Charges 540.00',
    'Charges @2% 1673.00',
    'Other Charges 10.00',
    'Vehicle No: MH-29-BE-5474 30 0 Bill Amt : 85323,00'
  ].join('\n');
  const parsed = parseSupplierBill(text, products);
  assert.equal(parsed.supplier, 'KRESCENT SOFT-SKILLS PVT LTD');
  assert.equal(parsed.invoice_number, 'B-2863');
  assert.equal(parsed.invoice_date, '2026-12-12');
  assert.equal(parsed.total_amount, 85323);
  assert.equal(parsed.additional_charges, 2223);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].product_id, 'hay-500');
  assert.equal(parsed.rows[0].cases, 30);
  assert.equal(parsed.rows[0].bottles, 0);
  assert.equal(parsed.rows[0].rate_per_case, 2770);
  assert.equal(parsed.rows[0].product_amount, 83100);
});

test('credit memo parser detects M/s supplier and does not confuse 500ml and 650ml', () => {
  const text = [
    'M/s Vive Samrat',
    'CREDIT MEMO',
    'Memo No : CM-42',
    'Date : 14/12/2026',
    'TUBORG STRONG PREMIUM CAN 500ml 5 0 125 2770 13850',
    'Grand Total : 13850.00'
  ].join('\n');
  const parsed = parseSupplierBill(text, products);
  assert.equal(parsed.document_type, 'credit_memo');
  assert.equal(parsed.supplier, 'M/s Vive Samrat');
  assert.equal(parsed.invoice_number, 'CM-42');
  assert.equal(parsed.rows[0].product_id, 'tub-500');
  assert.equal(matchSupplierProduct('Haywards 2000 Strong Can Beer', 650, products).id, 'hay-650');
});

test('landed cost allocates additional charges proportionately without double counting', () => {
  const cost = calculatePurchaseCosts({ productAmount: 83100, additionalCharges: 2223, subtotal: 83100, quantity: 720, caseCapacity: 24, ratePerCase: 2770 });
  assert.equal(cost.basicCase, 2770);
  assert.ok(Math.abs(cost.basicBottle - 115.4166667) < 0.0001);
  assert.ok(Math.abs(cost.landedBottle - 118.5041667) < 0.0001);
  assert.ok(Math.abs(cost.landedCase - 2844.1) < 0.001);
});

test('purchase validation rejects fractional case counts and unbalanced totals', () => {
  const base = { supplier: 'Supplier', invoiceNumber: 'INV-1', invoiceDate: '2026-12-12', totalAmount: 85323, additionalCharges: 2223, documentType: 'invoice' };
  const row = { product_id: 'hay-500', cases: 30, bottles: 0, rate_per_case: 2770, product_amount: 83100 };
  assert.deepEqual(validateSupplierPurchase({ ...base, rows: [row] }), []);
  assert.match(validateSupplierPurchase({ ...base, rows: [{ ...row, cases: 1.5 }] })[0], /whole number/);
  assert.match(validateSupplierPurchase({ ...base, totalAmount: 80000, rows: [row] })[0], /match the final invoice amount/);
});

test('ambiguous same-size product matches remain unmatched', () => {
  const ambiguous = [
    { id: 'a', name: 'King 500ml Strong', brand: 'King', size_ml: 500 },
    { id: 'b', name: 'King 500ml Premium', brand: 'King', size_ml: 500 }
  ];
  assert.equal(matchSupplierProduct('King Strong Premium', 500, ambiguous), null);
});

test('converts a per-bottle rate to the matching case rate when the line amount proves the unit', () => {
  const text = [
    'KRESCENT SOFT-SKILLS PVT LTD',
    'Inv No: B-2864',
    'Date: 13-12-2026',
    'HAYWARDS 2000 STRONG CAN BEER 500ml 30 0 125 115.42 83100.00',
    'Bill Amt: 83100.00'
  ].join('\n');
  const parsed = parseSupplierBill(text, products);
  assert.equal(parsed.rows[0].cases, 30);
  assert.equal(parsed.rows[0].rate_per_case, 2770.08);
  assert.match(parsed.rows[0].confidence, /per bottle/);
});

test('reads decimal comma currency without treating the cents as thousands', () => {
  assert.equal(moneyToNumber('85323,00'), 85323);
  assert.equal(moneyToNumber('83,100.00'), 83100);
});

test('repeated product lines with different batches or quantities are preserved', () => {
  const text = [
    'KRESCENT SOFT-SKILLS PVT LTD',
    'Inv No : INV-77',
    'Date : 20-12-2026',
    'HAYWARDS 2000 STRONG CAN BEER 111 500ml 1 0 125 2770 2770',
    'HAYWARDS 2000 STRONG CAN BEER 222 500ml 2 0 125 2770 5540',
    'Bill Amt : 8310.00'
  ].join('\n');
  const parsed = parseSupplierBill(text, products);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].product_id, 'hay-500');
  assert.equal(parsed.rows[1].cases, 2);
});

test('merges full-page product name with table OCR quantity, rate and separate amount line', () => {
  const text = [
    'TAX INVOICE',
    'KRESCENT SOFT-SKILLS PVT LTD',
    'Inv No : B-2863',
    'Date : 12-12-2026',
    'HAYWARDS 2000 STRONG CAN BEER 1309 11/26 500ml 39 0 428 arr 63100',
    'Amount : 3100.00',
    'Handling Charges 540,00',
    'Charges @2% 1673.00',
    'Other Charges 10.00',
    'Vehicle No: MH-29-BE-5474 30 0 Bill Amt :',
    '85323.00',
    '[[TABLE OCR]]',
    'BB Awards 2000 Strong CAN BEER 1309 11/26 500ml 30 To 125 2770 83t0d',
    'Ount : 83100.00'
  ].join('\n');
  const parsed = parseSupplierBill(text, products);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].product_id, 'hay-500');
  assert.match(parsed.rows[0].extracted_name, /HAYWARDS/i);
  assert.equal(parsed.rows[0].cases, 30);
  assert.equal(parsed.rows[0].bottles, 0);
  assert.equal(parsed.rows[0].rate_per_case, 2770);
  assert.equal(parsed.rows[0].product_amount, 83100);
  assert.equal(parsed.total_amount, 85323);
  assert.equal(parsed.additional_charges, 2223);
});
