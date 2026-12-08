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
