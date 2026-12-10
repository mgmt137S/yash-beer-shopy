import test from 'node:test';
import assert from 'node:assert/strict';
import { createOfflineQueue } from '../src/offline-queue.js';

function memoryStorage() {
  const scans = new Map();
  const snapshots = new Map();
  return {
    async putScan(item) { if (!scans.has(item.id) && scans.size >= 15) throw new Error('Offline scan queue is full (15 scans).'); scans.set(item.id, structuredClone(item)); },
    async getScans() { return [...scans.values()].map((item) => structuredClone(item)); },
    async deleteScan(id) { scans.delete(id); },
    async saveSnapshot(key, value) { snapshots.set(key, structuredClone(value)); },
    async getSnapshot(key) { return structuredClone(snapshots.get(key) ?? null); }
  };
}

test('offline scans persist exact timestamps and remain ordered', async () => {
  const queue = createOfflineQueue(memoryStorage());
  await queue.enqueue({ id: 'scan-b', barcode: '12345678', scanned_at: '2026-12-08T10:00:02.345Z' });
  await queue.enqueue({ id: 'scan-a', barcode: '12345679', scanned_at: '2026-12-08T10:00:01.123Z' });
  const pending = await queue.pending();
  assert.deepEqual(pending.map((item) => item.id), ['scan-a', 'scan-b']);
  assert.equal(pending[1].scanned_at, '2026-12-08T10:00:02.345Z');
});

test('failed sync retains the scan for later retry', async () => {
  const queue = createOfflineQueue(memoryStorage());
  await queue.enqueue({ id: 'scan-1', barcode: '12345678', scanned_at: '2026-12-08T10:00:00.000Z' });
  await queue.markFailed('scan-1', 'No fridge stock available');
  assert.equal((await queue.pending()).length, 0);
  assert.equal((await queue.all())[0].last_error, 'No fridge stock available');
  await queue.retryFailed('scan-1');
  assert.equal((await queue.pending()).length, 1);
});

test('only server-confirmed scans are removed from the queue', async () => {
  const queue = createOfflineQueue(memoryStorage());
  await queue.enqueue({ id: 'scan-1', barcode: '12345678', scanned_at: '2026-12-08T10:00:00.000Z' });
  await queue.enqueue({ id: 'scan-2', barcode: '12345679', scanned_at: '2026-12-08T10:00:01.000Z' });
  await queue.remove('scan-1');
  assert.deepEqual((await queue.all()).map((item) => item.id), ['scan-2']);
});

test('cached shop bootstrap survives an app restart', async () => {
  const storage = memoryStorage();
  const firstPageQueue = createOfflineQueue(storage);
  await firstPageQueue.saveSnapshot({ profile: { id: 'user-1' }, products: [{ id: 'beer-1' }] });
  const restartedPageQueue = createOfflineQueue(storage);
  assert.deepEqual(await restartedPageQueue.readSnapshot(), { profile: { id: 'user-1' }, products: [{ id: 'beer-1' }] });
});


test('offline sale cancellation request survives reload and is excluded from normal sync queue', async () => {
  const storage = memoryStorage();
  const firstPageQueue = createOfflineQueue(storage);
  await firstPageQueue.enqueue({ id: 'scan-cancel', barcode: '12345678', scanned_at: '2026-12-08T10:00:00.000Z', data_epoch: 'epoch-1' });
  await firstPageQueue.requestCancel('scan-cancel', '2026-12-08T10:00:20.000Z');
  const reopenedQueue = createOfflineQueue(storage);
  assert.equal((await reopenedQueue.pending()).length, 0);
  assert.equal((await reopenedQueue.cancelRequests()).length, 1);
  assert.equal((await reopenedQueue.cancelRequests())[0].cancel_requested_at, '2026-12-08T10:00:20.000Z');
  assert.equal((await reopenedQueue.cancelRequests())[0].data_epoch, 'epoch-1');
});


test('server confirmation cannot delete a concurrently requested local cancellation', async () => {
  const queue = createOfflineQueue(memoryStorage());
  await queue.enqueue({ id: 'scan-race', barcode: '12345678', scanned_at: '2026-12-08T10:00:00.000Z' });
  await queue.requestCancel('scan-race', '2026-12-08T10:00:15.000Z');
  assert.equal(await queue.removeIfPending('scan-race'), false);
  assert.equal((await queue.cancelRequests()).length, 1);
});


test('retrying a failed cancellation retries cancellation and never re-queues a sale', async () => {
  const queue = createOfflineQueue(memoryStorage());
  await queue.enqueue({ id: 'scan-cancel-failed', barcode: '12345678', scanned_at: '2026-12-08T10:00:00.000Z' });
  await queue.requestCancel('scan-cancel-failed', '2026-12-08T10:00:20.000Z');
  await queue.markFailed('scan-cancel-failed', 'Temporary cancellation failure');
  assert.equal((await queue.all())[0].status, 'cancel_failed');
  await queue.retryFailed('scan-cancel-failed');
  assert.equal((await queue.pending()).length, 0);
  assert.equal((await queue.cancelRequests()).length, 1);
});

test('offline queue accepts exactly 15 different scans and blocks the 16th', async () => {
  const queue = createOfflineQueue(memoryStorage());
  for (let i = 1; i <= 15; i++) {
    await queue.enqueue({ id: 'scan-' + i, barcode: String(10000000 + i), scanned_at: new Date(2026, 11, 8, 10, i).toISOString() });
  }
  assert.deepEqual(await queue.capacity(), { count: 15, max: 15, available: 0 });
  await assert.rejects(
    queue.enqueue({ id: 'scan-16', barcode: '20000016', scanned_at: '2026-12-08T10:16:00.000Z' }),
    /queue is full/
  );
  assert.equal((await queue.all()).length, 15);
});

test('a synced scan frees one slot for the next offline scan', async () => {
  const queue = createOfflineQueue(memoryStorage());
  for (let i = 1; i <= 15; i++) await queue.enqueue({ id: 'scan-' + i, barcode: String(10000000 + i) });
  await queue.remove('scan-1');
  await queue.enqueue({ id: 'scan-16', barcode: '20000016' });
  assert.equal((await queue.capacity()).available, 0);
});

test('offline queue keeps different beer products as separate records', async () => {
  const queue = createOfflineQueue(memoryStorage());
  await queue.enqueue({ id: 'beer-a', barcode: '11111111', product_id: 'a' });
  await queue.enqueue({ id: 'beer-b', barcode: '22222222', product_id: 'b' });
  assert.deepEqual((await queue.pending()).map(x => x.product_id), ['a', 'b']);
});

test('two scans of the same beer remain separate idempotent transactions', async () => {
  const queue = createOfflineQueue(memoryStorage());
  await queue.enqueue({ id: 'same-1', barcode: '11111111', product_id: 'a' });
  await queue.enqueue({ id: 'same-2', barcode: '11111111', product_id: 'a' });
  assert.deepEqual((await queue.pending()).map(x => x.id), ['same-1', 'same-2']);
});

test('stable idempotency key remains unchanged after failed retry', async () => {
  const queue = createOfflineQueue(memoryStorage());
  await queue.enqueue({ id: 'stable-uuid', barcode: '11111111' });
  await queue.markFailed('stable-uuid', 'Temporary network failure');
  await queue.retryFailed('stable-uuid');
  assert.equal((await queue.pending())[0].id, 'stable-uuid');
});

test('failed scans still occupy a slot until resolved or removed', async () => {
  const queue = createOfflineQueue(memoryStorage());
  for (let i = 0; i < 15; i++) await queue.enqueue({ id: 'failed-' + i, barcode: '11111111' });
  await queue.markFailed('failed-0', 'Stock conflict');
  await assert.rejects(queue.enqueue({ id: 'extra-failed', barcode: '22222222' }), /queue is full/);
});

test('cancellation requests also count toward the 15 saved-record capacity', async () => {
  const queue = createOfflineQueue(memoryStorage());
  for (let i = 0; i < 15; i++) await queue.enqueue({ id: 'cancel-' + i, barcode: '11111111' });
  await queue.requestCancel('cancel-0');
  await assert.rejects(queue.enqueue({ id: 'extra-cancel', barcode: '22222222' }), /queue is full/);
});

test('queue retains all 15 scans across reload in chronological order', async () => {
  const storage = memoryStorage();
  const first = createOfflineQueue(storage);
  for (let i = 0; i < 15; i++) await first.enqueue({ id: 'reload-' + i, barcode: String(11111111 + i), scanned_at: new Date(Date.UTC(2026, 11, 10, 10, i)).toISOString() });
  const reopened = createOfflineQueue(storage);
  assert.equal((await reopened.all()).length, 15);
  assert.equal((await reopened.all())[0].id, 'reload-0');
  assert.equal((await reopened.capacity()).available, 0);
});
