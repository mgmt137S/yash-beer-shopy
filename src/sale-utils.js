export function isConfirmedBarcodeSale(result) {
  if (!result || result.status !== 'completed' || typeof result.sale_id !== 'string' || !result.sale_id) return false;
  const amount = Number(result.amount ?? result.total_amount);
  return Number.isFinite(amount) && amount >= 0;
}

export function resolveSaleProduct(line, products = []) {
  if (!line?.product_id) return null;
  const related = Array.isArray(line.products) ? line.products[0] : line.products;
  return (products || []).find((product) => product?.id === line.product_id) ||
    (related?.id === line.product_id ? related : null);
}
