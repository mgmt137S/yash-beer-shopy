import webpush from 'web-push';

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || VAPID_PUBLIC_KEY;
const VAPID_PRIVATE_KEY = VAPID_PRIVATE_KEY;


async function supabaseRequest(path, accessToken, method = 'GET', body, prefer = 'return=minimal') {
  const headers = { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' };
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(SUPABASE_URL + '/rest/v1/' + path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const error = new Error(data?.message || data?.hint || ('Supabase request failed (' + response.status + ')'));
    error.status = response.status;
    throw error;
  }
  return data;
}

async function sendPushToSubscriptions(subscriptions, payload, accessToken) {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'https://beer-shopy.vercel.app',
    VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY
  );
  const outcomes = await Promise.allSettled(subscriptions.map(async subscription => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await webpush.sendNotification(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
          payload,
          { TTL: 3600, urgency: 'high' }
        );
        return 'sent';
      } catch (error) {
        if ([401, 403, 404, 410].includes(Number(error.statusCode))) {
          // A rotated VAPID key or expired browser endpoint makes this device
          // subscription unusable. Remove only this endpoint; the device will
          // register a fresh subscription automatically when its app is active.
          await supabaseRequest(
            'rpc/delete_shop_push_subscription_for_notification',
            accessToken,
            'POST',
            { p_endpoint: subscription.endpoint },
            null
          ).catch(cleanupError => {
            console.warn('Could not remove stale phone subscription', cleanupError?.message || cleanupError);
          });
          throw error;
        }
        const retryable = [408, 425, 429, 500, 502, 503, 504].includes(Number(error.statusCode));
        if (!retryable || attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
      }
    }
    throw new Error('Push delivery retry limit reached');
  }));
  return {
    sent: outcomes.filter(item => item.status === 'fulfilled').length,
    failed: outcomes.filter(item => item.status === 'rejected').length,
    total: outcomes.length,
    errors: outcomes.filter(item => item.status === 'rejected').map(item => ({
      statusCode: item.reason?.statusCode || null,
      message: String(item.reason?.message || 'Push provider rejected the notification').slice(0, 240)
    }))
  };
}


async function updateNotificationOutbox(saleId, status, result, errorText, accessToken) {
  if (!saleId) return;
  const now = new Date().toISOString();
  await supabaseRequest(
    'push_notification_outbox?sale_id=eq.' + encodeURIComponent(saleId),
    accessToken,
    'PATCH',
    {
      status,
      attempts: 1,
      last_attempt_at: now,
      sent_count: Number(result?.sent || 0),
      failed_count: Number(result?.failed || 0),
      last_error: errorText ? String(errorText).slice(0, 500) : null,
      delivered_at: status === 'sent' ? now : null
    },
    null
  ).catch(error => console.error('Could not update sale notification outbox', { saleId, message: error?.message || error }));
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!SUPABASE_URL || !SUPABASE_KEY || !VAPID_PRIVATE_KEY || !VAPID_PUBLIC_KEY) {
    return res.status(503).json({ error: 'Phone notification service is not configured', missing: [!SUPABASE_URL?'SUPABASE_URL':null,!SUPABASE_KEY?'SUPABASE_PUBLISHABLE_KEY':null,!VAPID_PRIVATE_KEY?'VAPID_PRIVATE_KEY':null,!VAPID_PUBLIC_KEY?'VAPID_PUBLIC_KEY':null].filter(Boolean) });
  }
  const authorization = req.headers.authorization || '';
  const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!accessToken) return res.status(401).json({ error: 'Sign in required' });
  try {
    const authResponse = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + accessToken } });
    if (!authResponse.ok) return res.status(401).json({ error: 'Your shop session is invalid or expired' });
    const user = await authResponse.json();

    // Every authorized shop sale fans out to every registered shop phone,
    // regardless of whether that phone is signed in as Super Admin or Management.
    const subscriptions = await supabaseRequest(
      'rpc/get_shop_push_subscriptions_for_notification',
      accessToken,
      'POST',
      {},
      null
    );
    console.info('Shop push targets resolved', { userId: user.id, subscriptionCount: subscriptions?.length || 0, test: req.body?.test === true });

    if (req.body?.test === true) {
      if (!subscriptions?.length) {
      await updateNotificationOutbox(saleId, 'failed', { sent: 0, failed: 0 }, 'No registered shop phone subscriptions', accessToken);
      return res.status(200).json({ sent: 0, failed: 0, total: 0, message: 'No phone is subscribed for this shop yet' });
    }
      const testPayload = JSON.stringify({
        title: 'YASH BEER SHOP · Test notification',
        body: 'Phone push delivery is working on this device.',
        icon: '/icons/icon-192.svg',
        tag: 'yash-beer-shop-push-test-' + Date.now(),
        data: { url: '/', userId: user.id, test: true }
      });
      const result = await sendPushToSubscriptions(subscriptions, testPayload, accessToken);
      return res.status(result.sent > 0 ? 200 : 502).json(result);
    }

    const saleId = String(req.body?.sale_id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(saleId)) {
      return res.status(400).json({ error: 'A valid completed sale ID is required' });
    }

    // Read sale + line items through a role-checked SECURITY DEFINER RPC.
    // This avoids relying on account-specific table RLS for notification details.
    const details = await supabaseRequest(
      'rpc/get_sale_notification_details',
      accessToken,
      'POST',
      { p_sale_id: saleId },
      null
    );
    const sale = details?.sale;
    const lines = details?.items || [];
    if (!sale) return res.status(404).json({ error: 'Completed sale not found for this shop' });
    if (!lines.length) return res.status(404).json({ error: 'Sale item details are unavailable' });
    if (!subscriptions?.length) return res.status(200).json({ sent: 0, failed: 0, total: 0, message: 'No phone is subscribed for this shop yet' });

    const quantity = lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0);
    const amount = Number(sale.total_amount || 0);
    const firstProduct = lines[0]?.products || {};
    const title = lines.length === 1 ? ((firstProduct.name || 'Beer') + ' sold') : 'Beer sale completed';
    const body = quantity + ' bottle' + (quantity === 1 ? '' : 's') + ' · ₹' + amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const payload = JSON.stringify({
      title,
      body,
      icon: firstProduct.image_url || '/icons/icon-192.svg',
      image: firstProduct.image_url || undefined,
      tag: 'yash-beer-sale-' + saleId,
      data: { url: '/', saleId, userId: user.id }
    });

    const result = await sendPushToSubscriptions(subscriptions, payload, accessToken);
    const deliveryStatus = result.sent === result.total && result.total > 0 ? 'sent' : result.sent > 0 ? 'partial' : 'failed';
    await updateNotificationOutbox(saleId, deliveryStatus, result, result.errors?.[0]?.message || null, accessToken);
    console.info('Sale push delivery result', { saleId, total: result.total, sent: result.sent, failed: result.failed, deliveryStatus });
    return res.status(result.sent > 0 && result.failed === 0 ? 200 : 502).json(result);
  } catch (error) {
    console.error('Phone sale notification failed', error);
    return res.status(error.status === 401 ? 401 : 500).json({
      error: 'Could not send the sale notification',
      detail: String(error?.message || 'Unknown notification error').slice(0, 240)
    });
  }
}
