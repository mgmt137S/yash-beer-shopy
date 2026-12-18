export function isConfirmedBarcodeSale(result) {
  if (!result || result.status !== 'completed' || typeof result.sale_id !== 'string' || !result.sale_id) return false;
  const amount = Number(result.amount ?? result.total_amount);
  return Number.isFinite(amount) && amount >= 0;
}

export function resolveSaleProduct(line, products = []) {
  if (!line) return null;
  const relatedValue = line.products ?? line.product;
  const related = Array.isArray(relatedValue) ? relatedValue[0] : relatedValue;
  const snapshot = line.product_snapshot ?? line.product_details ?? null;
  const productId = line.product_id ?? related?.id ?? snapshot?.id;
  return (products || []).find((product) => product?.id === productId) ||
    (related && (!productId || related.id === productId) ? related : null) ||
    (snapshot && (!productId || snapshot.id === productId) ? snapshot : null);
}
