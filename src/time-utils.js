export function formatIndiaDateTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Time unavailable';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).format(date).replace(/\\b(am|pm)\\b/gi, (marker) => marker.toUpperCase());
}

export function formatIndiaHour(hour) {
  const value = Number(hour);
  if (!Number.isInteger(value) || value < 0 || value > 23) return 'Time unavailable';
  return `${value % 12 || 12}:00 ${value < 12 ? 'AM' : 'PM'}`;
}

export function indiaTimestampFrom12Hour(date, hour, minute, period) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('Choose a valid sale date');
  if (!/^(0[1-9]|1[0-2])$/.test(String(hour))) throw new Error('Choose an hour from 01 to 12');
  if (!/^(0[0-9]|[1-5][0-9])$/.test(String(minute))) throw new Error('Choose a valid minute');
  if (!['AM', 'PM'].includes(period)) throw new Error('Choose AM or PM');
  const h = Number(hour) % 12 + (period === 'PM' ? 12 : 0);
  const iso = `${date}T${String(h).padStart(2, '0')}:${minute}:00+05:30`;
  const result = new Date(iso);
  if (!Number.isFinite(result.getTime())) throw new Error('Invalid sale date and time');
  return result.toISOString();
}

export function isWithinSaleCancellationWindow(createdAt, now = Date.now()) {
  const created = Date.parse(createdAt);
  const current = Number(now);
  if (!Number.isFinite(created) || !Number.isFinite(current)) return false;
  const elapsed = current - created;
  return elapsed >= 0 && elapsed <= 180000;
}
