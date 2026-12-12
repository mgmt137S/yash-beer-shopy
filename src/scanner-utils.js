const STATUS_PATTERNS = [
  /^totalcounters\s*=\s*\d+$/i,
  /^batteryvolume\s*=\s*\d+%?$/i,
  /^%%alltim\d+$/i,
  /^%%all\*tidis$/i
];

function getKnownBarcodes(products) {
  return [...new Set((products || [])
    .filter((product) => product?.is_active !== false)
    .map((product) => String(product?.barcode ?? '').trim())
    .filter((barcode) => /^\d{8,64}$/.test(barcode)))];
}

/**
 * Decodes a scanner keyboard-wedge payload without ever guessing a product.
 * Non-losing-mode status labels are ignored. If multiple known product barcodes
 * were delivered as one uninterrupted stream, they are split only when the
 * product catalogue provides exactly one unambiguous segmentation.
 */
export function decodeScannerPayload(raw, products = [], prefix = '') {
  const original = String(raw ?? '');
  let payload = original.trim();
  if (!payload) return { kind: 'empty', raw: original };

  const configuredPrefix = String(prefix ?? '');
  if (configuredPrefix && payload.startsWith(configuredPrefix)) {
    payload = payload.slice(configuredPrefix.length).trim();
  }
  payload = payload.replace(/[\s\u0000-\u001f]+/g, '');
  if (!payload) return { kind: 'empty', raw: original };

  if (STATUS_PATTERNS.some((pattern) => pattern.test(payload))) {
    return { kind: 'status', raw: original, message: 'Scanner status message' };
  }

  const known = getKnownBarcodes(products);
  const knownSet = new Set(known);
  if (knownSet.has(payload)) {
    return { kind: 'matched', raw: original, barcodes: [payload] };
  }

  // Some AT-1100LW firmware emits this exact command token before data.
  // Strip it only when the remainder is a known catalogue barcode stream.
  const scannerCommandPrefix = '%%ALL*TIDIS';
  if (payload.startsWith(scannerCommandPrefix)) {
    const remainder = payload.slice(scannerCommandPrefix.length);
    if (knownSet.has(remainder)) return { kind: 'matched', raw: original, barcodes: [remainder] };
    if (/^\d+$/.test(remainder)) {
      const remainderLengths = [...new Set(known.map((barcode) => barcode.length))].sort((a, b) => b - a);
      const memoized = new Map();
      const splitRemainder = (offset) => {
        if (offset === remainder.length) return [[]];
        if (memoized.has(offset)) return memoized.get(offset);
        const solutions = [];
        for (const length of remainderLengths) {
          const barcode = remainder.slice(offset, offset + length);
          if (barcode.length !== length || !knownSet.has(barcode)) continue;
          for (const rest of splitRemainder(offset + length)) {
            solutions.push([barcode, ...rest]);
            if (solutions.length > 1) break;
          }
          if (solutions.length > 1) break;
        }
        memoized.set(offset, solutions);
        return solutions;
      };
      const solutions = splitRemainder(0);
      if (solutions.length === 1) return { kind: 'matched', raw: original, barcodes: solutions[0] };
      if (solutions.length > 1) return { kind: 'ambiguous', raw: original, code: remainder };
    }
    return { kind: 'status', raw: original, message: 'Scanner command token' };
  }

  if (!/^\d+$/.test(payload)) {
    return { kind: 'status', raw: original, message: 'Non-product scanner control data' };
  }

  const lengths = [...new Set(known.map((barcode) => barcode.length))].sort((a, b) => b - a);
  const memo = new Map();
  const split = (offset) => {
    if (offset === payload.length) return [[]];
    if (memo.has(offset)) return memo.get(offset);
    const solutions = [];
    for (const length of lengths) {
      const barcode = payload.slice(offset, offset + length);
      if (barcode.length !== length || !knownSet.has(barcode)) continue;
      for (const rest of split(offset + length)) {
        solutions.push([barcode, ...rest]);
        if (solutions.length > 1) break;
      }
      if (solutions.length > 1) break;
    }
    memo.set(offset, solutions);
    return solutions;
  };

  const solutions = split(0);
  if (solutions.length === 1) return { kind: 'matched', raw: original, barcodes: solutions[0] };
  if (solutions.length > 1) return { kind: 'ambiguous', raw: original, code: payload };
  return { kind: 'unknown', raw: original, code: payload };
}
