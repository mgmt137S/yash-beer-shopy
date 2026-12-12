export function pushSubscriptionMatchesKey(subscription, publicKey) {
  const current = subscription?.options?.applicationServerKey;
  if (!current || !publicKey) return false;
  try {
    const bytes = current instanceof ArrayBuffer
      ? new Uint8Array(current)
      : ArrayBuffer.isView(current)
        ? new Uint8Array(current.buffer, current.byteOffset, current.byteLength)
        : null;
    if (!bytes) return false;
    let binary = '';
    for (let index = 0; index < bytes.length; index += 1) {
      binary += String.fromCharCode(bytes[index]);
    }
    const encoded = globalThis.btoa(binary)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    return encoded === String(publicKey).replace(/=+$/g, '');
  } catch {
    return false;
  }
}
