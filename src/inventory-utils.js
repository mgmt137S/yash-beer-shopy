export function getCaseBreakdown(quantity, capacity) {
  const units = Math.max(0, Math.trunc(Number(quantity) || 0));
  const caseCapacity = Math.max(1, Math.trunc(Number(capacity) || 1));
  return {
    cases: Math.floor(units / caseCapacity),
    loose: units % caseCapacity
  };
}

export function sortByGodownStock(products, balances) {
  const stockByProduct = new Map(
    (balances || [])
      .filter((balance) => balance?.location === 'godown')
      .map((balance) => [balance.product_id, Number(balance.quantity) || 0])
  );

  return [...(products || [])].sort((a, b) => {
    const aCases = Math.floor((stockByProduct.get(a.id) || 0) / Math.max(1, Number(a.case_capacity) || 1));
    const bCases = Math.floor((stockByProduct.get(b.id) || 0) / Math.max(1, Number(b.case_capacity) || 1));
    return bCases - aCases;
  });
}


export function getGodownLowStockCases(products, balances) {
  const stockByProduct = new Map(
    (balances || [])
      .filter((balance) => balance?.location === 'godown')
      .map((balance) => [balance.product_id, Math.max(0, Number(balance.quantity) || 0)])
  );

  return (products || [])
    .filter((product) => product?.is_active !== false && product.low_stock_reminder_enabled !== false)
    .map((product) => {
      const capacity = Math.max(1, Number(product.case_capacity) || 1);
      const currentCases = Math.floor((stockByProduct.get(product.id) || 0) / capacity);
      const thresholdCases = Math.ceil(Math.max(0, Number(product.godown_low_stock) || 0) / capacity);
      return { product, currentCases, thresholdCases };
    })
    .filter((row) => row.thresholdCases > 0 && row.currentCases <= row.thresholdCases);
}
