export function withTimeout(promise, timeoutMs, label = 'Request') {
 let timer;
 const timeout = new Promise((_, reject) => {
  timer = setTimeout(() => reject(new Error(label + ' timed out after ' + Math.ceil(timeoutMs / 1000) + ' seconds.')), timeoutMs);
 });
 return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

export function createTimeoutFetch(timeoutMs = 15000) {
 return async function fetchWithTimeout(input, init = {}) {
  const controller = new AbortController();
  const requestSignal = init.signal || (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
  const relayAbort = () => controller.abort(requestSignal?.reason);
  if (requestSignal?.aborted) relayAbort();
  else requestSignal?.addEventListener('abort', relayAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('Network request timed out')), timeoutMs);
  try {
   return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
   if (controller.signal.aborted && !requestSignal?.aborted) {
    throw new Error('Network request timed out after ' + Math.ceil(timeoutMs / 1000) + ' seconds.');
   }
   throw error;
  } finally {
   clearTimeout(timer);
   requestSignal?.removeEventListener('abort', relayAbort);
  }
 };
}

export function describeConnectionError(error) {
 const message = error?.message || String(error || 'Unknown error');
 const normalized = message.toLowerCase();
 if (normalized.includes('timeout') || normalized.includes('timed out') || normalized.includes('abort')) {
  return 'The shop server took too long to respond. Check your internet connection and tap Retry.';
 }
 if (normalized.includes('failed to fetch') || normalized.includes('networkerror') || normalized.includes('network request') || normalized.includes('load failed') || normalized.includes('offline')) {
  return 'Connection to the shop server was interrupted. Check your internet and tap Retry.';
 }
 if (normalized.includes('jwt') || normalized.includes('refresh token') || normalized.includes('unauthorized') || normalized.includes('invalid login')) {
  return 'Your login session may have expired. Retry the connection or sign in again.';
 }
 return 'Shop data could not be loaded: ' + message;
}
