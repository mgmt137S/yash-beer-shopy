import webpush from 'web-push';

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;

async function supabaseRequest(path, accessToken, method = 'GET') {
  const response = await fetch(SUPABASE_URL + '/rest/v1/' + path, {
    method,
    headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'return=minimal' }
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

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!SUPABASE_URL || !SUPABASE_KEY || !process.env.VAPID_PRIVATE_KEY || !process.env.VITE_VAPID_PUBLIC_KEY) {
    return res.status(503).json({ error: 'Phone notification service is not configured' });
  }
  const authorization = req.headers.authorization || '';
  const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!accessToken) return res.status(401).json({ error: 'Sign in required' });
  try {
    const authResponse = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + accessToken } });
    if (!authResponse.ok) return res.status(401).json({ error: 'Your shop session is invalid or expired' });
    const user = await authResponse.json();
    const saleId = String(req.body?.sale_id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(saleId)) {
      return res.status(400).json({ error: 'A valid completed sale ID is required' });
    }
    const sales = await supabaseRequest('sales?select=id,total_amount,status,created_at,recorded_at&id=eq.' + encodeURIComponent(saleId) + '&status=eq.completed&limit=1', accessToken);
    if (!sales?.length) return res.status(404).json({ error: 'Completed sale not found for this signed-in account' });
    const lines = await supabaseRequest('sale_items?select=quantity,selling_price_snapshot,line_total,products(name,image_url)&sale_id=eq.' + encodeURIComponent(saleId), accessToken);
    if (!lines?.length) return res.status(404).json({ error: 'Sale item details are unavailable' });
    const subscriptions = await supabaseRequest('push_subscriptions?select=id,endpoint,p256dh,auth', accessToken);
    if (!subscriptions?.length) return res.status(200).json({ sent: 0, message: 'No phone is subscribed for this account yet' });

    const quantity = lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0);
    const amount = Number(sales[0].total_amount || 0);
    const firstProduct = lines[0]?.products || {};
    const title = lines.length === 1 ? ((firstProduct.name || 'Beer') + ' sold') : 'Beer sale completed';
    const body = quantity + ' bottle' + (quantity === 1 ? '' : 's') + ' · ₹' + amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const payload = JSON.stringify({
      title, body,
      icon: firstProduct.image_url || '/icons/icon-192.svg',
      image: firstProduct.image_url || undefined,
      tag: 'yash-beer-sale-' + saleId,
      data: { url: '/', saleId, userId: user.id }
    });

    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://beer-shopy.vercel.app', process.env.VITE_VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    const outcomes = await Promise.allSettled(subscriptions.map(async subscription => {
      try {
        await webpush.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, payload, { TTL: 3600 });
        return 'sent';
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await supabaseRequest('push_subscriptions?endpoint=eq.' + encodeURIComponent(subscription.endpoint), accessToken, 'DELETE').catch(() => {});
        }
        throw error;
      }
    }));
    const sent = outcomes.filter(item => item.status === 'fulfilled').length;
    return res.status(200).json({ sent, failed: outcomes.length - sent });
  } catch (error) {
    console.error('Phone sale notification failed', error);
    return res.status(error.status === 401 ? 401 : 500).json({ error: 'Could not send the sale notification' });
  }
}
