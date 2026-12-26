export const moneyToNumber = value => {
  const raw = String(value ?? '').replace(/[₹\s]/g, '').replace(/[^0-9,.-]/g, '');
  if (!raw) return 0;
  let normalized = raw;
  if (raw.includes(',') && raw.includes('.')) {
    normalized = raw.lastIndexOf(',') > raw.lastIndexOf('.')
      ? raw.replace(/\./g, '').replace(',', '.')
      : raw.replace(/,/g, '');
  } else if (raw.includes(',') && /,\d{2}$/.test(raw)) {
    normalized = raw.replace(',', '.');
  } else {
    normalized = raw.replace(/,/g, '');
  }
  const number = Number(normalized);
  return Number.isFinite(number) ? number : 0;
};

export const cleanProductText = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function matchSupplierProduct(line, size, products = []) {
  const source = cleanProductText(line);
  const candidates = products.filter(product => Number(product.size_ml) === Number(size));
  const scored = candidates.map(product => {
    const fullName = cleanProductText(product.name);
    const brand = cleanProductText(product.brand || product.name);
    const tokens = String(product.brand || product.name).toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(token => token && !['beer', 'strong', 'can', 'bottle', 'premium', 'lager'].includes(token));
    const allTokens = tokens.length > 0 && tokens.every(token =>
      source.includes(token) || (token.length > 5 && (source.includes(token.slice(1)) || source.includes(token.slice(-5))))
    );
    return {
      product,
      score: fullName && source.includes(fullName) ? 1 :
        brand && source.includes(brand) ? .98 : allTokens ? .9 : 0
    };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length || (scored[1] && scored[0].score === scored[1].score)) return null;
  return scored[0].product;
}

const sizePattern = /\b([0-9S]{2,4})\s*m(?:l|i|1|!)?(?=$|\s|[|,;:])/i;

const readInvoiceDate = source => {
  const match = String(source).match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/);
  return match ? match[3] + '-' + match[2].padStart(2, '0') + '-' + match[1].padStart(2, '0') : '';
};

const readInvoiceNumber = source => {
  const match = String(source).match(/(?:invoice\s*(?:no|number)|inv\s*no|bill\s*no|memo\s*no)\s*[:#.-]?\s*([a-z0-9/-]+)/i);
  return match?.[1]?.replace(/[.,;:]$/, '') || '';
};

const inferRatePerCase = row => {
  const capacity = Number(row.case_capacity || 0);
  const cases = Number(row.cases || 0);
  const bottles = Number(row.bottles || 0);
  const amount = moneyToNumber(row.product_amount);
  const rate = moneyToNumber(row.rate_per_case);
  const units = cases * capacity + bottles;
  if (!capacity || !units || !amount || !rate) return row;

  const caseAmount = rate * (cases + bottles / capacity);
  const bottleAmount = rate * units;
  const tolerance = Math.max(2, amount * .02);
  const caseFits = Math.abs(caseAmount - amount) <= tolerance;
  const bottleFits = Math.abs(bottleAmount - amount) <= tolerance;

  if (bottleFits && !caseFits) {
    row.rate_per_case = Number((rate * capacity).toFixed(2));
    row.uncertain = true;
    row.confidence = 'Rate appears per bottle; converted to case rate — verify';
  } else if (!caseFits && !bottleFits) {
    if (row.amount_line_derived && capacity > 0) {
      const effectiveCases = cases + bottles / capacity;
      row.rate_per_case = Number((amount / effectiveCases).toFixed(2));
      row.uncertain = true;
      row.confidence = 'Case rate calculated from printed product amount and quantity — verify';
    } else {
      row.uncertain = true;
      row.confidence = 'Rate / amount do not reconcile — verify manually';
    }
  }
  return row;
};

const rowQuality = row =>
  (row.rate_per_case > 0 ? 1 : 0) +
  (row.product_amount > 0 ? 1 : 0) +
  (!row.uncertain ? 2 : 0) +
  (row.product_id ? 1 : 0) +
  (row.source_kind === 'table' ? 1 : 0);

export function parseSupplierBill(text, products = []) {
  const source = String(text || '');
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const isCreditMemo = /credit\s*(memo|note)/i.test(source);
  const rows = [];
  let tableSection = false;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line === '[[TABLE OCR]]') { tableSection = true; continue; }
    const sourceKind = tableSection ? 'table' : 'full';
    const sizeMatch = line.match(sizePattern);
    if (!sizeMatch) continue;

    const size = Number(sizeMatch[1].replace(/S/gi, '5').replace(/O/gi, '0'));
    const tail = line.slice((sizeMatch.index || 0) + sizeMatch[0].length);
    const values = (tail.match(/\d[\d,]*(?:[.,]\d{1,2})?/g) || []).map(moneyToNumber);
    let cases = 0, bottles = 0, rate = 0, amount = 0, uncertain = false;

    if (values.length >= 5) {
      cases = Math.round(values[0]);
      bottles = Math.round(values[1]);
      rate = values[values.length - 2];
      amount = values[values.length - 1];
    } else if (values.length === 4) {
      cases = Math.round(values[0]);
      bottles = Math.round(values[1]);
      rate = values[2];
      amount = values[3];
      uncertain = true;
    } else if (values.length === 3) {
      cases = Math.round(values[0]);
      rate = values[1];
      amount = values[2];
      uncertain = true;
    } else if (values.length === 2) {
      cases = Math.round(values[0]);
      amount = values[1];
      uncertain = true;
    } else {
      uncertain = true;
    }

    const name = line.slice(0, sizeMatch.index).replace(/^\s*\d+[).:-]?\s*/, '').replace(/[|:;]+$/, '').trim();
    if (!name || (!cases && !bottles && !amount)) continue;
    const product = matchSupplierProduct(name, size, products);
    const row = {
      id: 'line-' + index,
      extracted_name: name,
      product_id: product?.id || '',
      size_ml: size,
      cases,
      bottles,
      rate_per_case: rate,
      product_amount: amount,
      case_capacity: Number(product?.case_capacity || 0),
      source_kind: sourceKind,
      matched: Boolean(product),
      uncertain: uncertain || !product,
      confidence: product
        ? (uncertain ? 'Possible match — verify quantity and rate' : 'Matched by product name and exact size')
        : 'Unmatched product — select manually'
    };
    inferRatePerCase(row);

    const duplicate = rows.findIndex(existing =>
      existing.size_ml === size &&
      ((product?.id && existing.product_id === product.id) ||
       cleanProductText(existing.extracted_name) === cleanProductText(name)) &&
      (existing.source_kind !== row.source_kind ||
       (Number(existing.cases) === Number(row.cases) && Number(existing.bottles) === Number(row.bottles)))
    );
    if (duplicate < 0) rows.push(row);
    else if (rowQuality(row) > rowQuality(rows[duplicate])) {
      const previous = rows[duplicate];
      rows[duplicate] = { ...row, extracted_name: previous.product_id ? previous.extracted_name : row.extracted_name, product_id: previous.product_id || row.product_id, matched: Boolean(previous.product_id || row.product_id), case_capacity: previous.case_capacity || row.case_capacity };
    }
  }

  const totalMatch = source.match(/(?:bill\s*amt|bill\s*amount|net\s*amount|grand\s*total|total\s*amount|net\s*payable)\s*[: ]*₹?\s*([\d,]+(?:[.,]\d{2})?)/i);
  const decimalAmounts = (source.match(/\b\d[\d,]*[.,]\d{2}\b/g) || []).map(moneyToNumber);
  const total = totalMatch ? moneyToNumber(totalMatch[1]) : Math.max(0, ...decimalAmounts);

  // A one-product invoice may print total cases and loose bottles beside the vehicle number.
  // Prefer this explicit footer quantity when row OCR has split or missed the CS column.
  if (rows.length === 1) {
    const footer = source.match(/vehicle\s*no[\s:.-]*[a-z]{1,3}[- ]?\d{2}[- ]?[a-z]{1,3}[- ]?\d{4}[\s|,:]+(\d+)[\s|,:]+(\d+)/i);
    if (footer) {
      rows[0].cases = Number(footer[1]);
      rows[0].bottles = Number(footer[2]);
      rows[0].uncertain = true;
      rows[0].confidence = 'Quantity cross-checked with invoice footer — verify';
    }
    const printedAmounts = lines
      .filter(line => /(amount|amt|ount)/i.test(line) && !/(bill\s*amt|grand\s*total|net\s*payable)/i.test(line))
      .flatMap(line => (line.match(/\d[\d,]*(?:[.,]\d{1,2})?/g) || []).map(moneyToNumber))
      .filter(value => value > 0 && (total <= 0 || value < total));
    const printedProductAmount = Math.max(0, ...printedAmounts);
    if (printedProductAmount > 0) {
      rows[0].product_amount = printedProductAmount;
      rows[0].amount_line_derived = true;
      rows[0].uncertain = true;
      rows[0].confidence = 'Product amount read from a separate invoice amount line — verify';
    }
    const capacity = Number(rows[0].case_capacity || 0);
    const effectiveCases = capacity > 0
      ? rows[0].cases + rows[0].bottles / capacity
      : rows[0].cases;
    if (!rows[0].rate_per_case && effectiveCases > 0 && rows[0].product_amount > 0) {
      rows[0].rate_per_case = Number((rows[0].product_amount / effectiveCases).toFixed(2));
      rows[0].uncertain = true;
      rows[0].confidence = 'Case rate calculated from line amount and quantity — verify';
    }
    if (!rows[0].product_amount && rows[0].rate_per_case > 0 && effectiveCases > 0) {
      rows[0].product_amount = Number((rows[0].rate_per_case * effectiveCases).toFixed(2));
      rows[0].uncertain = true;
      rows[0].confidence = 'Line amount calculated from rate and quantity — verify';
    }
    inferRatePerCase(rows[0]);
  }

  // Allocate only the final-total difference. Partial OCR-read charge lines must
  // never overwrite a printed product amount or cause charges to be double-counted.
  const productSubtotal = rows.reduce((sum, row) => sum + moneyToNumber(row.product_amount), 0);
  const additionalCharges = total > 0 && productSubtotal > 0 && total >= productSubtotal
    ? Number((total - productSubtotal).toFixed(2)) : 0;
  if (total > 0 && productSubtotal > total + 1) {
    rows.forEach(row => {
      row.uncertain = true;
      row.confidence = 'Product amounts exceed invoice total — verify all amounts';
    });
  }

  const supplier = lines.find(line =>
    /\b(pvt\.?\s*ltd|private\s+limited|\bltd\.?|distributors?|beverages|breweries|spirits)\b/i.test(line) &&
    !/tax invoice|credit memo|invoice no|date|pan no|vat tin|fssai|licen[cs]e/i.test(line)
  ) || lines.find(line =>
    /^(?:m\/s\.?|messrs\.?)\s+/i.test(line) &&
    !/tax invoice|credit memo|invoice no|date|pan no|vat tin|fssai|licen[cs]e/i.test(line)
  ) || lines.find(line =>
    line.length > 4 && !/tax invoice|credit memo|invoice no|date|pan no|vat tin|fssai|licen[cs]e/i.test(line)
  ) || '';

  const invoiceNumber = readInvoiceNumber(source);
  const invoiceDate = readInvoiceDate(source);
  return {
    supplier,
    invoice_number: invoiceNumber,
    invoice_date: invoiceDate,
    document_type: isCreditMemo ? 'credit_memo' : 'invoice',
    total_amount: total,
    additional_charges: Number(additionalCharges.toFixed(2)),
    rows,
    raw_text: source,
    warnings: [
      ...(!supplier ? ['Supplier name needs manual verification'] : []),
      ...(!invoiceNumber ? ['Invoice / memo number was not detected'] : []),
      ...(!invoiceDate ? ['Invoice date was not detected'] : []),
      ...(!total ? ['Final invoice amount was not detected'] : []),
      ...(!rows.length ? ['No product rows were detected'] : [])
    ]
  };
}

export function calculatePurchaseCosts({
  productAmount,
  additionalCharges = 0,
  subtotal = 0,
  quantity = 0,
  caseCapacity = 0,
  ratePerCase = 0
}) {
  const amount = moneyToNumber(productAmount);
  const charges = moneyToNumber(additionalCharges);
  const allocatedCharges = subtotal > 0 ? charges * amount / subtotal : 0;
  const landedBottle = quantity > 0 ? (amount + allocatedCharges) / quantity : 0;
  const basicCase = moneyToNumber(ratePerCase);
  return {
    basicCase,
    basicBottle: caseCapacity > 0 ? basicCase / caseCapacity : 0,
    allocatedCharges,
    landedBottle,
    landedCase: landedBottle * caseCapacity
  };
}

export function validateSupplierPurchase({
  supplier,
  invoiceNumber,
  invoiceDate,
  rows,
  totalAmount,
  additionalCharges = 0,
  documentType = 'invoice'
}) {
  const errors = [];
  if (!String(supplier || '').trim()) errors.push('Supplier name is required.');
  if (!String(invoiceNumber || '').trim()) errors.push('Invoice number is required.');
  if (!invoiceDate) errors.push('Invoice date is required.');
  if (!['invoice', 'credit_memo'].includes(documentType)) errors.push('Choose a valid supplier document type.');
  if (!Array.isArray(rows) || !rows.length) errors.push('Add at least one product line.');

  for (const row of rows || []) {
    if (!row.product_id) errors.push('Match every product before confirming.');
    if (!Number.isInteger(Number(row.cases)) || Number(row.cases) < 0) errors.push('Cases must be a whole number of zero or more.');
    if (!Number.isInteger(Number(row.bottles)) || Number(row.bottles) < 0) errors.push('Loose bottles must be a whole number of zero or more.');
    if (Number(row.cases || 0) + Number(row.bottles || 0) <= 0) errors.push('Each product line must contain at least one case or loose bottle.');
    if (Number(row.rate_per_case || 0) < 0 || !Number.isFinite(Number(row.product_amount)) || Number(row.product_amount) < 0) {
      errors.push('Rates and product amounts must be valid non-negative numbers.');
    }
  }

  const subtotal = (rows || []).reduce((sum, row) => sum + moneyToNumber(row.product_amount), 0);
  const total = moneyToNumber(totalAmount);
  const charges = moneyToNumber(additionalCharges);
  if (charges < 0) errors.push('Additional charges cannot be negative.');
  if (total <= 0) errors.push('Enter a valid final invoice amount.');
  if (documentType === 'invoice' && subtotal <= 0) errors.push('Product amount must be greater than zero.');
  if (Math.abs(total - subtotal - charges) > 1) {
    errors.push('Product subtotal plus additional charges must match the final invoice amount.');
  }
  return [...new Set(errors)];
}
