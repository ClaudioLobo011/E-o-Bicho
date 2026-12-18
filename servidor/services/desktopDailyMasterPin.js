'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
});
const isPin = value => typeof value === 'string' && /^\d{6}$/.test(value);
const isGate = value => typeof value === 'string' && value.trim().toLowerCase() === 'lobosti';

function dayKey(now = new Date()) {
  const parts = Object.fromEntries(dateFormat.formatToParts(now).map(({ type, value }) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}

function dailyPin(secret = process.env.DESKTOP_DAILY_MASTER_SECRET, now = new Date()) {
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/i.test(secret)) return null;
  const digest = createHmac('sha256', Buffer.from(secret, 'hex')).update('lobosti:desktop-master:v1:' + dayKey(now)).digest();
  return String(digest.readUInt32BE(0) % 1000000).padStart(6, '0');
}

function verifyDailyPin(pin, secret, now) {
  const expected = dailyPin(secret, now);
  return Boolean(expected && isPin(pin) && timingSafeEqual(Buffer.from(pin), Buffer.from(expected)));
}

module.exports = { dayKey, dailyPin, isGate, isPin, verifyDailyPin };
