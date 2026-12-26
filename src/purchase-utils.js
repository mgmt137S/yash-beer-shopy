export const moneyToNumber = value => {
  const raw = String(value ?? '').replace(/[₹\\s]/g, '').replace(/[^0-9,.-]/g, '');
  if (!raw) return 0;
  let normalized = raw;
  if (raw.includes(',') && raw.includes('.')) {
    normalized = raw.lastIndexOf(',') > raw.lastIndexOf('.')
      ? raw.replace(/\\./g, '').replace(',', '.')
      : raw.replace(/,/g, '');
  } else if (raw.includes(',') && /,\\d{2}$/.test(raw)) {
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
    const name = cleanProductText(product.name), brand = cleanProductText(product.brand || product.name);
    const tokens = String(product.brand || product.name).toLowerCase().split(/[^a-z0-9]+/)
      .filter(token => token && !['beer','strong','can','bottle','premium','lager'].includes(token));
    return { product, score: name && source.includes(name) ? 1 : brand && source.includes(brand) ? .98 : tokens.length && tokens.every(token => source.includes(token)) ? .9 : 0 };
  }).filter(item => item.score > 0).sort((a,b) => b.score - a.score);
  if (!scored.length || (scored[1] && scored[0].score === scored[1].score)) return null;
  return scored[0].product;
}
const sizePattern = /\\b(180|250|330|375|[5S][0O]0|650|750|1000)\\s*m(?:l|i|1|!)?(?=$|\\s|[|,;:])/i;
const validSizes = new Set([180,250,330,375,500,650,750,1000]);
export function parseSupplierBill(text, products = []) {
  const source = String(text || ''), lines = source.split(/\\r?\\n/).map(line => line.trim()).filter(Boolean);
  const credit = /credit\\s*(memo|note)/i.test(source), rows = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index], sizeMatch = line.match(sizePattern);
    if (!sizeMatch) continue;
    const size = Number(sizeMatch[1].toUpperCase().replace(/S/g, '5').replace(/O/g, '0'));
    if (!validSizes.has(size)) continue;
    const tail = line.slice((sizeMatch.index || 0) + sizeMatch[0].length);
    const values = (tail.match(/\\d[\\d,]*(?:[.,]\\d{1,2})?/g) || []).map(moneyToNumber);
    let cases = 0, bottles = 0, rate = 0, amount = 0, uncertain = false;
    if (values.length >= 4) {
      cases = Math.round(values[0]); bottles = Math.round(values[1]);
      rate = values.at(-2); amount = values.at(-1);
    } else if (values.length === 3) {
      cases = Math.round(values[0]); rate = values[1]; amount = values[2]; uncertain = true;
    } else if (values.length === 2) {
      cases = Math.round(values[0]); amount = values[1]; uncertain = true;
    } else uncertain = true;
    const name = line.slice(0, sizeMatch.index).replace(/^\\s*\\d+[).:-]?\\s*/, '').replace(/[|:;]+$/, '').trim();
    if (!name || (!cases && !bottles && !amount)) continue;
    const product = matchSupplierProduct(name, size, products);
    const row = {
      id: 'line-' + index, extracted_name: name, product_id: product?.id || '',
      size_ml: size, cases, bottles, rate_per_case: rate, product_amount: amount,
      matched: Boolean(product), uncertain: uncertain || !product,
      confidence: product ? (uncertain ? 'Possible match — verify quantity and rate' : 'Matched by product name and exact size') : 'Unmatched product — select manually'
    };
    // The full-page and table-crop OCR passes may return the same row twice.
    // Deduplicate only identical line values; retain separate batches / repeated product lines.
    const duplicate = rows.findIndex(existing =>
      existing.size_ml === size &&
      ((product?.id && existing.product_id === product.id) || cleanProductText(existing.extracted_name) === cleanProductText(name)) &&
      Number(existing.cases) === Number(row.cases) &&
      Number(existing.bottles) === Number(row.bottles) &&
      Number(existing.rate_per_case) === Number(row.rate_per_case) &&
      Number(existing.product_amount) === Number(row.product_amount)
    );
    if (duplicate < 0) rows.push(row); else if (rows[duplicate].uncertain && !row.uncertain) rows[duplicate] = row;
  }

  // A one-product supplier bill often repeats total cases and loose bottles beside
  // the vehicle number. Prefer this explicit footer quantity over a noisy row OCR.
  if (rows.length === 1) {
    const footer = source.match(/vehicle\\s*no\\s*[:.]?\\s*[a-z]{1,3}[- ]?\\d{2}[- ]?[a-z]{1,3}[- ]?\\d{4}\\s+(\\d+)\\s+(\\d+)/i);
    if (footer) {
      rows[0].cases = Number(footer[1]);
      rows[0].bottles = Number(footer[2]);
      rows[0].uncertain = true;
      rows[0].confidence = 'Quantity cross-checked with invoice footer — verify';
    }
  }

  // Resolve whether the printed rate is per case or per bottle using the matched
  // product's saved case capacity and the printed line amount.
  for (const row of rows) {
    const product = products.find(item => item.id === row.product_id);
    const capacity = Number(product?.case_capacity || 0);
    const units = Number(row.cases || 0) * capacity + Number(row.bottles || 0);
    if (capacity > 0 && units > 0 && row.rate_per_case > 0 && row.product_amount > 0) {
      const caseAmount = row.rate_per_case * (Number(row.cases || 0) + Number(row.bottles || 0) / capacity);
      const bottleAmount = row.rate_per_case * units;
      const tolerance = Math.max(2, row.product_amount * .02);
      const caseFits = Math.abs(caseAmount - row.product_amount) <= tolerance;
      const bottleFits = Math.abs(bottleAmount - row.product_amount) <= tolerance;
      if (bottleFits && !caseFits) {
        row.rate_per_case = Number((row.rate_per_case * capacity).toFixed(2));
        row.uncertain = true;
        row.confidence = 'Rate appears per bottle; converted to case rate — verify';
      } else if (!caseFits && !bottleFits) {
        row.uncertain = true;
        row.confidence = 'Rate / amount do not reconcile — verify manually';
      }
    } else if (capacity > 0 && units > 0 && row.rate_per_case <= 0 && row.product_amount > 0) {
      row.rate_per_case = Number((row.product_amount / (Number(row.cases || 0) + Number(row.bottles || 0) / capacity)).toFixed(2));
      row.uncertain = true;
      row.confidence = 'Case rate calculated from line amount and quantity — verify';
    } else if (capacity > 0 && units > 0 && row.product_amount <= 0 && row.rate_per_case > 0) {
      row.product_amount = Number((row.rate_per_case * (Number(row.cases || 0) + Number(row.bottles || 0) / capacity)).toFixed(2));
      row.uncertain = true;
      row.confidence = 'Line amount calculated from rate and quantity — verify';
    }
  }

  // Read only a labelled total. Accept both decimal-point and OCR decimal-comma forms.
  const totalMatch = source.match(/(?:bill\\s*amt|bill\\s*amount|net\\s*amount|grand\\s*total|total\\s*amount|net\\s*payable)\\s*[: ]*₹?\\s*([\\d,]+(?:[.,]\\d{2})?)/i);
  const total = totalMatch ? moneyToNumber(totalMatch[1]) : 0;
  const subtotal = rows.reduce((sum, row) => sum + row.product_amount, 0);
  const additionalCharges = total >= subtotal && total > 0 && subtotal > 0 ? Number((total - subtotal).toFixed(2)) : 0;
  if (total > 0 && subtotal > total + 1) {
    rows.forEach(row => { row.uncertain = true; row.confidence = 'Product amounts exceed invoice total — verify all amounts'; });
  }

  const invoiceNumber = source.match(/(?:invoice\\s*(?:no|number)|inv\\s*no|bill\\s*no|memo\\s*no)\\s*[:#.-]?\\s*([a-z0-9/-]+)/i)?.[1]?.replace(/[.,;:]$/, '') || '';
  const dateMatch = source.match(/\\b(\\d{1,2})[\\/-](\\d{1,2})[\\/-](20\\d{2})\\b/);
  const invoiceDate = dateMatch ? dateMatch[3] + '-' + dateMatch[2].padStart(2,'0') + '-' + dateMatch[1].padStart(2,'0') : '';
  const supplier = lines.find(line => /^(?:m\\/s\\.?|messrs\\.?)\\s+/i.test(line) && !/tax invoice|credit memo|invoice no|date|pan no|vat tin|fssai|licen[cs]e/i.test(line))
    || lines.find(line => /\\b(pvt\\.?\\s*ltd|private\\s+limited|\\bltd\\.?|distributors|distributor|beverages|breweries|spirits)\\b/i.test(line) && !/tax invoice|credit memo|invoice no|date|pan no|vat tin|fssai|licen[cs]e/i.test(line)) || '';
  return { supplier, invoice_number: invoiceNumber, invoice_date: invoiceDate, document_type: credit ? 'credit_memo' : 'invoice', total_amount: total, additional_charges: additionalCharges, rows, raw_text: source, warnings: [...(!supplier ? ['Supplier name needs manual verification'] : []), ...(!invoiceNumber ? ['Invoice / memo number was not detected'] : []), ...(!invoiceDate ? ['Invoice date was not detected'] : []), ...(!total ? ['Final invoice amount was not detected'] : []), ...(!rows.length ? ['No product rows were detected'] : [])] };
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
