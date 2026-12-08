export function sortByGodownStock(products, balances) {
  const stockByProduct = new Map(
    (balances || [])
      .filter((balance) => balance?.location === 'godown')
      .map((balance) => [balance.product_id, Number(balance.quantity) || 0])
  );

  return [...(products || [])].sort(
    (a, b) => (stockByProduct.get(b.id) || 0) - (stockByProduct.get(a.id) || 0)
  );
}
