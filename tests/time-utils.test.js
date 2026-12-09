import test from 'node:test';
import assert from 'node:assert/strict';
import { formatIndiaDateTime, formatIndiaHour, indiaTimestampFrom12Hour, isWithinSaleCancellationWindow } from '../src/time-utils.js';

test('India time labels use 12-hour AM/PM format', () => {
  assert.equal(formatIndiaHour(0), '12:00 AM');
  assert.equal(formatIndiaHour(12), '12:00 PM');
  assert.equal(formatIndiaHour(18), '6:00 PM');
  assert.equal(formatIndiaHour(24), 'Time unavailable');
});

test('India timestamp conversion correctly handles 12 AM and 12 PM', () => {
  assert.equal(indiaTimestampFrom12Hour('2026-12-09','12','00','AM'), '2026-12-08T18:30:00.000Z');
  assert.equal(indiaTimestampFrom12Hour('2026-12-09','12','00','PM'), '2026-12-09T06:30:00.000Z');
  assert.equal(indiaTimestampFrom12Hour('2026-12-09','08','30','PM'), '2026-12-09T15:00:00.000Z');
  assert.throws(() => indiaTimestampFrom12Hour('2026-12-09','13','00','PM'));
});

test('Three-minute cancellation is allowed through the inclusive boundary only', () => {
  const created='2026-12-09T10:00:00.000Z';
  assert.equal(isWithinSaleCancellationWindow(created, Date.parse(created)), true);
  assert.equal(isWithinSaleCancellationWindow(created, Date.parse(created)+180000), true);
  assert.equal(isWithinSaleCancellationWindow(created, Date.parse(created)+180001), false);
  assert.equal(isWithinSaleCancellationWindow(created, Date.parse(created)-1), false);
});

test('India date/time display includes AM or PM', () => {
  const formatted = formatIndiaDateTime('2026-12-09T15:00:00.000Z');
  assert.match(formatted, /PM/);
});
