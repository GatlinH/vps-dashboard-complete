import { getBillingMonths, getSourceCurrency, validateDailyReference } from './currency.js';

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

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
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

export function validateDailyQuote(payload, nowMs = Date.now()) {
  return isPlainObject(payload) ? validateDailyReference(payload, nowMs) : null;
}

export function convertAmount(amount, from, to, quote, nowMs = Date.now()) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;
  if (!Number.isFinite(nowMs)) return null;

  const source = normalizeCurrency(from);
  const target = normalizeCurrency(to);
  if (!source || !target) return null;
  if (source === target) return amount;

  if (!validateDailyQuote(quote, nowMs)) return null;

  const converted = (amount / quote.rates[source]) * quote.rates[target];
  return Number.isFinite(converted) ? converted : null;
}
