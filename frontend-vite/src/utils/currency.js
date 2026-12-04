import '../globals/dashboardGlobals.js';
/**
 * utils/currency.js
 * 货币换算 + 剩余价值计算
 */
import { state } from '../store/state.js';
import { t } from '../core/preferences.js';

const referenceEndpoint = '/api/v1/exchange/rates?base=USD';
const referenceCacheKey = 'vps:fx:usd-reference:v1';
const referenceRefreshIntervalMs = 60 * 60 * 1000;
let lastValidQuoteTimestampMs = null;
let lastRefreshAt = null;
let requestGeneration = 0;
let activeRequest = null;
let lastValidDailyReference = null;

export function validateDailyReference(payload, nowMs = Date.now()) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.kind !== 'daily_reference' || payload.provider !== 'frankfurter' ||
      payload.base !== 'USD' || payload.fallback === true ||
      typeof payload.stale !== 'boolean' || typeof payload.from_cache !== 'boolean') return null;
  const { rates, rate_date: rateDate } = payload;
  if (!rates || typeof rates !== 'object' || Array.isArray(rates) || rates.USD !== 1 ||
      !['CNY', 'EUR', 'GBP', 'JPY', 'HKD'].every(key =>
        typeof rates[key] === 'number' && Number.isFinite(rates[key]) && rates[key] > 0)) return null;
  if (typeof rateDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rateDate)) return null;
  const dateMs = Date.parse(`${rateDate}T00:00:00Z`);
  const beijing = new Date(nowMs + 8 * 60 * 60 * 1000);
  if (!Number.isFinite(nowMs) || !Number.isFinite(beijing.getTime()) ||
      !Number.isFinite(dateMs) || new Date(dateMs).toISOString().slice(0, 10) !== rateDate) return null;
  const todayMs = Date.parse(`${beijing.toISOString().slice(0, 10)}T00:00:00Z`);
  if (dateMs > todayMs || todayMs - dateMs > 7 * 86_400_000) return null;
  return {
    kind: 'daily_reference', provider: 'frankfurter', base: 'USD',
    rates: Object.fromEntries(['USD', 'CNY', 'EUR', 'GBP', 'JPY', 'HKD'].map(key => [key, rates[key]])),
    rate_date: rateDate, stale: payload.stale, from_cache: payload.from_cache,
  };
}

function validateRatesPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  if ('kind' in payload || 'provider' in payload || 'rate_date' in payload) {
    return validateDailyReference(payload) !== null;
  }
  const { rates, time_last_update: sourceTime } = payload;
  return payload.fallback !== true
    && payload.base === 'USD'
    && rates && typeof rates === 'object' && !Array.isArray(rates)
    && rates.USD === 1
    && Number.isFinite(rates.CNY) && rates.CNY > 0
    && Number.isFinite(rates.EUR) && rates.EUR > 0
    && typeof sourceTime === 'string' && sourceTime !== 'fallback'
    && Number.isFinite(Date.parse(sourceTime));
}

function applyReference(payload, status) {
  const { USD, CNY, EUR } = payload.rates;
  state.exchangeRates = { USD, CNY, EUR };
  lastValidDailyReference = payload.kind === 'daily_reference' ? validateDailyReference(payload) : null;
  state.exchangeRatesUpdatedAt = lastValidDailyReference ? payload.rate_date : payload.time_last_update;
  state.exchangeRatesSource = referenceEndpoint;
  state.exchangeRatesStatus = status;
  lastValidQuoteTimestampMs = Date.parse(state.exchangeRatesUpdatedAt);
}

function retainReference() {
  state.exchangeRatesStatus = lastValidQuoteTimestampMs === null ? 'default_estimate' : 'cached_ref';
}

try {
  const saved = localStorage.getItem(referenceCacheKey);
  if (saved !== null) {
    const payload = JSON.parse(saved);
    if (!validateRatesPayload(payload)) throw new Error('Invalid cached reference quote');
    applyReference(payload, 'cached_ref');
  }
} catch (_) {
  try { localStorage.removeItem(referenceCacheKey); } catch (_) {}
}

/** 将 CNY 金额格式化为当前货币字符串 */
export function toDisplay(cnyAmount) {
  const { currency, exchangeRates } = state;
  const amount = Number(cnyAmount || 0);
  const cnyRate = Number(exchangeRates.CNY || 7.26);
  const eurRate = Number(exchangeRates.EUR || 0.92);
  if (currency === 'CNY') return `¥${amount.toFixed(0)}`;
  if (currency === 'USD') return `$${(amount / cnyRate).toFixed(2)}`;
  if (currency === 'EUR') return `€${(amount / cnyRate * eurRate).toFixed(2)}`;
  return `¥${amount.toFixed(0)}`;
}

export function sourceAmountToCny(amount, symbol = '') {
  const value = Number(amount || 0);
  const { exchangeRates } = state;
  const cnyRate = Number(exchangeRates.CNY || 7.26);
  const eurRate = Number(exchangeRates.EUR || 0.92);
  const normalized = String(symbol || '').trim().toUpperCase();
  if (!Number.isFinite(value)) return 0;
  if (normalized === '$' || normalized === 'USD') return value * cnyRate;
  if (normalized === '€' || normalized === 'EUR') return eurRate > 0 ? value / eurRate * cnyRate : value * cnyRate;
  return value;
}

export function getSourceCurrency(server = {}) {
  return server.currency || server.currency_sym || server.agent_config?.billing?.currency || server.billing?.currency || '¥';
}

/** 计算服务器剩余价值信息 */
export function calcResidualValue(server) {
  const now = new Date();
  const expiry = new Date(server.expiry);
  const msLeft = expiry - now;
  if (msLeft <= 0) return { pct: 0, daysLeft: 0, value: 0, monthsLeft: '0.0' };
  const daysLeft = Math.ceil(msLeft / 86400000);
  const monthsLeft = daysLeft / 30;
  const months = getBillingMonths(server);
  const totalDays = months === 12 ? 365 : months === 6 ? 183 : months === 3 ? 92 : 30;
  const sourcePriceCny = sourceAmountToCny(server.price, getSourceCurrency(server));
  const pct = Math.min(100, Math.max(0, (daysLeft / totalDays) * 100));
  const dailyRate = sourcePriceCny / totalDays;
  const value = dailyRate * Math.min(daysLeft, totalDays);
  return { pct: Math.round(pct), daysLeft, value: Math.round(value), monthsLeft: monthsLeft.toFixed(1) };
}

function getPeriodMonths(period) {
  const normalized = String(period || 'monthly').toLowerCase();
  const map = {
    monthly: 1, month: 1, '1': 1, '月': 1,
    quarterly: 3, quarter: 3, '3': 3, '季': 3,
    semiannual: 6, semi_annually: 6, halfyearly: 6, half_yearly: 6, halfyear: 6, '6': 6, '半年': 6,
    yearly: 12, annual: 12, annually: 12, year: 12, '12': 12, '年': 12,
  };
  return map[normalized] || 1;
}

export function getBillingMonths(server = {}) {
  return getPeriodMonths(server.period || server.agent_config?.billing?.period || server.agent_config?.billing?.period_months);
}

/** 获取服务器月均价格（CNY） */
export function getMonthlyPrice(server) {
  const priceCny = sourceAmountToCny(server.price, getSourceCurrency(server));
  return priceCny / getBillingMonths(server);
}

export function isExchangeRateRefreshDue() {
  return !activeRequest && (lastRefreshAt === null || Date.now() - lastRefreshAt >= referenceRefreshIntervalMs);
}

export function cancelExchangeRateRefresh() {
  requestGeneration += 1;
  if (!activeRequest) return;
  const previous = activeRequest;
  activeRequest = null;
  clearTimeout(previous.timer);
  previous.controller.abort();
  previous.reject(new Error('Reference refresh cancelled'));
}

export function refreshExchangeRates({ force = false } = {}) {
  if (activeRequest && !force) return activeRequest.promise;
  if (force) cancelExchangeRateRefresh();
  const generation = ++requestGeneration;
  const controller = new AbortController();
  const request = { controller, timer: null, reject: null, promise: null };
  const timeout = new Promise((resolve, reject) => {
    request.reject = reject;
    request.timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Reference refresh timed out'));
    }, 3500);
  });
  activeRequest = request;
  lastRefreshAt = Date.now();
  retainReference();
  updateRateDisplay();
  const loadReference = async () => {
    const res = await fetch(referenceEndpoint, {
      method: 'GET',
      credentials: 'same-origin',
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`Reference request failed: ${res.status}`);
    const payload = await res.json();
    if (!validateRatesPayload(payload)) throw new Error('Invalid reference quote');
    return payload;
  };
  request.promise = Promise.race([loadReference(), timeout]).then((payload) => {
    if (generation !== requestGeneration || controller.signal.aborted) return state.exchangeRates;
    const timestamp = Date.parse(payload.kind === 'daily_reference' ? payload.rate_date : payload.time_last_update);
    if (lastValidQuoteTimestampMs !== null && timestamp < lastValidQuoteTimestampMs) {
      throw new Error('Older reference quote ignored');
    }
    applyReference(payload, payload.kind === 'daily_reference' && (payload.stale || payload.from_cache) ? 'cached_ref' : 'live_ref');
    lastRefreshAt = Date.now();
    try { localStorage.setItem(referenceCacheKey, JSON.stringify(payload)); } catch (_) {}
    return state.exchangeRates;
  }).catch((error) => {
    if (generation === requestGeneration) {
      window.__DBG__.EXCHANGE_RATE_ERROR = String(error?.message || error);
      retainReference();
    }
    return state.exchangeRates;
  }).finally(() => {
    clearTimeout(request.timer);
    if (generation === requestGeneration) {
      activeRequest = null;
      updateRateDisplay();
    }
  });
  return request.promise;
}

/** 更新导航汇率显示文字 */
export function updateRateDisplay() {
  const el = document.getElementById('rateDisplay');
  if (!el) return;
  const { currency, exchangeRates, exchangeRatesStatus } = state;
  const cny = Number(exchangeRates.CNY || 0).toFixed(2);
  const eur = Number(exchangeRates.EUR || 0).toFixed(4);
  const map = {
    CNY: `1 USD = ${cny} CNY`,
    USD: `${t('fxBase')} USD`,
    EUR: `1 USD = ${eur} EUR`,
  };
  const labels = { live_ref: t('fxLive'), cached_ref: t('fxCached'), default_estimate: t('fxDefault') };
  if (lastValidDailyReference) {
    const old = exchangeRatesStatus === 'cached_ref' || !validateDailyReference(lastValidDailyReference);
    const label = t(lastValidDailyReference.stale ? 'calcFxStale' : old ? 'fxDailyCached' : 'calcFxReference');
    el.textContent = `${label} ${map[currency] || map.CNY} · ${lastValidDailyReference.rate_date}`;
    return;
  }
  const sourceTime = lastValidQuoteTimestampMs === null
    ? t('fxUnsynced')
    : `${t('fxQuote')} ${new Date(lastValidQuoteTimestampMs).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
  el.textContent = `${labels[exchangeRatesStatus] || labels.default_estimate} ${map[currency] || map.CNY} · ${sourceTime}`;
}

/**
 * 本地估值计算（与后端 /estimate 算法保持一致，作为离线 fallback）
 * @param {{
 *   price: number,
 *   period: string,      'monthly'|'quarterly'|'yearly'|'1'|'3'|'12'
 *   buy_date: string,    YYYY-MM-DD
 *   expiry?: string,     YYYY-MM-DD（可选，优先使用）
 *   premium_percent?: number
 * }} params
 * @returns {{
 *   price, period, buy_date, expiry, total_days,
 *   days_used, days_left, daily_rate,
 *   consumed_value, residual_value,
 *   premium_percent, suggested_price, residual_percent
 * }}
 */
export function calcEstimateLocal({ price, period, buy_date, expiry, premium_percent = 0 }) {
  const PERIOD_DAYS = { monthly: 30, quarterly: 92, yearly: 365, '1': 30, '3': 92, '12': 365 };
  const PERIOD_NORM = { '1': 'monthly', '3': 'quarterly', '12': 'yearly' };
  const normPeriod  = PERIOD_NORM[String(period)] || period;
  const totalDays   = PERIOD_DAYS[String(period)] || 30;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const buyDate   = new Date(buy_date);
  const expiryDate = expiry ? new Date(expiry) : new Date(buyDate.getTime() + totalDays * 86400000);

  const daysUsed   = Math.max(0, Math.round((today - buyDate) / 86400000));
  const daysLeft   = Math.max(0, Math.round((expiryDate - today) / 86400000));
  const dailyRate  = price / totalDays;
  const consumed   = Math.round(Math.min(price, dailyRate * daysUsed));
  const residual   = Math.round(Math.max(0, dailyRate * daysLeft));
  const suggested  = Math.round(residual * (1 + premium_percent / 100));
  const pct        = totalDays > 0 ? Math.max(0, Math.min(100, Math.round(daysLeft / totalDays * 100))) : 0;

  return {
    price,
    period: normPeriod,
    buy_date,
    expiry: expiryDate.toISOString().split('T')[0],
    total_days: totalDays,
    days_used: daysUsed,
    days_left: daysLeft,
    daily_rate: Math.round(dailyRate * 100) / 100,
    consumed_value: consumed,
    residual_value: residual,
    premium_percent,
    suggested_price: suggested,
    residual_percent: pct,
  };
}
