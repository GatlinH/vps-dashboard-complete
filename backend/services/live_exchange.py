"""Opt-in Twelve Data display feed; authorization and a key are operator prerequisites."""

import json
import math
import os
from datetime import datetime, timezone
from time import time

import requests
from flask import jsonify

import extensions


_URL = 'https://api.twelvedata.com/exchange_rate'
_SYMBOLS = ('USD/CNY', 'EUR/USD')
_CACHE = 'vps:exchange:live:v1:twelvedata:quotes'
_GUARD = 'vps:exchange:live:v1:twelvedata:miss'


def _payload(quotes):
    if not isinstance(quotes, list) or len(quotes) != 2:
        raise ValueError('invalid quotes')
    now = time()
    rates = []
    timestamps = []
    for quote, symbol in zip(quotes, _SYMBOLS):
        if not isinstance(quote, dict) or quote.get('symbol') != symbol:
            raise ValueError('invalid symbol')
        raw_rate = quote.get('rate')
        if isinstance(raw_rate, bool) or not isinstance(raw_rate, (str, int, float)):
            raise ValueError('invalid rate')
        rate = float(raw_rate)
        if not math.isfinite(rate) or rate <= 0:
            raise ValueError('invalid rate')
        timestamp = quote.get('timestamp')
        if type(timestamp) is not int or not now - 120 <= timestamp <= now + 5:
            raise ValueError('invalid timestamp')
        rates.append(rate)
        timestamps.append(timestamp)
    if max(timestamps) - min(timestamps) > 60:
        raise ValueError('quote skew')
    eur = 1 / rates[1]
    if not math.isfinite(eur) or eur <= 0:
        raise ValueError('invalid conversion')
    oldest = min(timestamps)
    return {
        'kind': 'live',
        'provider': 'twelvedata',
        'base': 'USD',
        'rates': {'USD': 1, 'CNY': rates[0], 'EUR': eur},
        'quoted_at': _iso_utc(oldest),
        'expires_at': _iso_utc(oldest + 120),
    }


def _iso_utc(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat().replace('+00:00', 'Z')


def _response(payload, status):
    response = jsonify(payload)
    response.status_code = status
    response.headers['Cache-Control'] = 'no-store'
    return response


def live_rates_response():
    if (os.environ.get('FX_LIVE_PROVIDER') != 'twelvedata'
            or os.environ.get('FX_LIVE_TWELVE_DATA_DISPLAY_AUTHORIZED') != '1'):
        return _response({'error': 'live_fx_not_configured'}, 503)
    api_key = os.environ.get('FX_LIVE_TWELVE_DATA_API_KEY', '').strip()
    if not api_key:
        return _response({'error': 'live_fx_not_configured'}, 503)

    try:
        cache = extensions.redis_client
        cached = cache.get(_CACHE)
        if cached is not None:
            return _response(_payload(json.loads(cached)), 200)
        if not cache.set(_GUARD, 'busy', nx=True, ex=12):
            return _response({'error': 'live_fx_unavailable'}, 503)
        quotes = []
        for symbol in _SYMBOLS:
            response = requests.get(
                _URL,
                params={'symbol': symbol, 'apikey': api_key},
                timeout=(1, 2.5),
                allow_redirects=False,
            )
            try:
                if response.status_code != 200:
                    raise ValueError('upstream unavailable')
                quotes.append(response.json())
            finally:
                response.close()
        _payload(quotes)
        cache.setex(_CACHE, 30, json.dumps(quotes, allow_nan=False))
        return _response(_payload(quotes), 200)
    except Exception:
        return _response({'error': 'live_fx_unavailable'}, 503)
