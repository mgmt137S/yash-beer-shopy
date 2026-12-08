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


export function calculateGodownValuation(products, balances) {
  const stockByProduct = new Map(
    (balances || [])
      .filter((balance) => balance?.location === 'godown')
      .map((balance) => [balance.product_id, Math.max(0, Number(balance.quantity) || 0)])
  );

  const rows = (products || [])
    .filter((product) => product?.is_active !== false)
    .map((product) => {
      const units = stockByProduct.get(product.id) || 0;
      const capacity = Math.max(1, Number(product.case_capacity) || 1);
      const purchaseCost = Math.max(0, Number(product.purchase_cost) || 0);
      const sellingPrice = Math.max(0, Number(product.selling_price) || 0);
      const cases = Math.floor(units / capacity);
      const looseUnits = units % capacity;
      const purchaseValue = units * purchaseCost;
      const potentialSellingValue = units * sellingPrice;
      const expectedProfit = potentialSellingValue - purchaseValue;

      return {
        product,
        units,
        cases,
        looseUnits,
        purchaseValue,
        potentialSellingValue,
        expectedProfit,
        marginPercent: potentialSellingValue > 0 ? (expectedProfit / potentialSellingValue) * 100 : 0
      };
    });

  const purchaseValue = rows.reduce((sum, row) => sum + row.purchaseValue, 0);
  const potentialSellingValue = rows.reduce((sum, row) => sum + row.potentialSellingValue, 0);
  const expectedProfit = potentialSellingValue - purchaseValue;

  return {
    rows,
    totalCases: rows.reduce((sum, row) => sum + row.cases, 0),
    totalLooseUnits: rows.reduce((sum, row) => sum + row.looseUnits, 0),
    totalUnits: rows.reduce((sum, row) => sum + row.units, 0),
    purchaseValue,
    potentialSellingValue,
    expectedProfit,
    marginPercent: potentialSellingValue > 0 ? (expectedProfit / potentialSellingValue) * 100 : 0
  };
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
      const thresholdCases = Math.floor(Math.max(0, Number(product.godown_low_stock) || 0) / capacity);
      return { product, currentCases, thresholdCases };
    })
    .filter((row) => row.thresholdCases > 0 && row.currentCases <= row.thresholdCases);
}
