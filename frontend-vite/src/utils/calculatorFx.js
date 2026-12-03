import { getBillingMonths, getSourceCurrency } from './currency.js';

const CURRENCY_ALIASES = {
  CNY: 'CNY',
  '¥': 'CNY',
  '￥': 'CNY',
  USD: 'USD',
  $: 'USD',
  EUR: 'EUR',
  '€': 'EUR',
};

const PERIOD_DAYS = { 1: 30, 3: 92, 6: 183, 12: 365 };

function normalizeCurrency(value) {
  if (typeof value !== 'string') return null;
  return CURRENCY_ALIASES[value.trim().toUpperCase()] ?? null;
}

function parseUtcIso(value) {
  if (typeof value !== 'string') return null;

  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?Z$/.exec(value);
  if (!match) return null;

  const [, year, month, day, hour, minute, second, fraction = ''] = match;
  const milliseconds = Number((fraction + '000').slice(0, 3));
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(Number(hour), Number(minute), Number(second), milliseconds);

  const timestamp = date.getTime();
  if (
    !Number.isFinite(timestamp) ||
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== Number(second)
  ) {
    return null;
  }

  return timestamp;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validRates(rates) {
  return (
    isPlainObject(rates) &&
    rates.USD === 1 &&
    typeof rates.CNY === 'number' &&
    Number.isFinite(rates.CNY) &&
    rates.CNY > 0 &&
    typeof rates.EUR === 'number' &&
    Number.isFinite(rates.EUR) &&
    rates.EUR > 0
  );
}

function quoteTimesAreFresh(quotedAt, nowMs) {
  return (
    Number.isFinite(quotedAt) &&
    nowMs - quotedAt <= 120_000 &&
    quotedAt - nowMs <= 5_000
  );
}

function parseExpiry(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== 'string' || value.trim() === '') return null;

  const trimmed = value.trim();
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) return numeric;

  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function parsePrice(value) {
  if (typeof value === 'boolean' || value == null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const price = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(price) && price > 0 ? price : null;
}

export function nominalResidual(server, nowMs = Date.now()) {
  if (!isPlainObject(server) || !Number.isFinite(nowMs)) return null;

  const price = parsePrice(server.price);
  if (price === null) return null;

  const expiry = parseExpiry(
    server.expires_at ?? server.expiresAt ?? server.expiry ?? server.expire_at ?? server.expireAt,
  );
  if (expiry === null) return null;

  const months = Number(getBillingMonths(server));
  const periodDays = PERIOD_DAYS[months];
  if (!periodDays) return null;

  const currency = normalizeCurrency(getSourceCurrency(server));
  if (!currency) return null;

  const remainingDays = Math.max(0, Math.ceil((expiry - nowMs) / 86_400_000));
  return { currency, amount: price * Math.min(remainingDays, periodDays) / periodDays };
}

export function validateLiveQuote(payload, nowMs = Date.now()) {
  if (!isPlainObject(payload) || !Number.isFinite(nowMs)) return null;
  if (payload.kind !== 'live' || payload.provider !== 'twelvedata' || payload.base !== 'USD') {
    return null;
  }
  if (!validRates(payload.rates)) return null;

  const quotedAt = parseUtcIso(payload.quoted_at);
  const expiresAt = parseUtcIso(payload.expires_at);
  if (
    quotedAt === null ||
    expiresAt === null ||
    !quoteTimesAreFresh(quotedAt, nowMs) ||
    expiresAt <= nowMs ||
    expiresAt > quotedAt + 120_000
  ) {
    return null;
  }

  return {
    rates: { USD: 1, CNY: payload.rates.CNY, EUR: payload.rates.EUR },
    quotedAt: payload.quoted_at,
    expiresAt,
  };
}

export function convertAmount(amount, from, to, quote, nowMs = Date.now()) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;
  if (!Number.isFinite(nowMs)) return null;

  const source = normalizeCurrency(from);
  const target = normalizeCurrency(to);
  if (!source || !target) return null;
  if (source === target) return amount;

  if (!isPlainObject(quote) || !validRates(quote.rates)) return null;
  if (
    typeof quote.expiresAt !== 'number' ||
    !Number.isFinite(quote.expiresAt) ||
    quote.expiresAt <= nowMs
  ) {
    return null;
  }

  const quotedAt = parseUtcIso(quote.quotedAt);
  if (
    quotedAt === null ||
    !quoteTimesAreFresh(quotedAt, nowMs) ||
    quote.expiresAt > quotedAt + 120_000
  ) {
    return null;
  }

  const converted = (amount / quote.rates[source]) * quote.rates[target];
  return Number.isFinite(converted) ? converted : null;
}
