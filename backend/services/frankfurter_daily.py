"""Public daily references, with a cross-worker, cross-base Redis attempt guard."""

import json
import logging
import math
from datetime import date, datetime, timedelta, timezone

import requests
from flask import jsonify, request
from redis.exceptions import WatchError

import extensions


URL = 'https://api.frankfurter.dev/v2/rates'
QUOTES = ('CNY', 'EUR', 'GBP', 'JPY', 'HKD')
CURRENCIES = ('USD',) + QUOTES
CACHE = 'vps:exchange:daily:frankfurter:v2:latest'
GUARD = 'vps:exchange:daily:frankfurter:v2:attempt:'
TTL = 9 * 86400
LOCAL_ZONE = timezone(timedelta(hours=8))
log = logging.getLogger(__name__)


def _now():
    return datetime.now(LOCAL_ZONE)


def _today():
    return _now().astimezone(LOCAL_ZONE).date()


def _day(value):
    if not isinstance(value, str):
        raise ValueError('invalid date')
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value:
        raise ValueError('date must be ISO date-only')
    return parsed


def _recent(value, today):
    if not 0 <= (today - _day(value)).days <= 7:
        raise ValueError('reference outside permitted date window')


def _positive(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
        raise ValueError('invalid rate')
    return value


def _validate(snapshot, today):
    if (not isinstance(snapshot, dict)
            or snapshot.get('provider') != 'frankfurter'
            or snapshot.get('kind') != 'daily_reference'
            or snapshot.get('base') != 'USD'):
        raise ValueError('invalid provenance')
    _recent(snapshot.get('rate_date'), today)
    _recent(snapshot.get('fetched_day'), today)
    if snapshot['rate_date'] > snapshot['fetched_day']:
        raise ValueError('invalid fetched day')
    rates = snapshot.get('rates')
    if not isinstance(rates, dict) or set(rates) != set(CURRENCIES):
        raise ValueError('invalid currencies')
    for value in rates.values():
        _positive(value)
    if rates['USD'] != 1:
        raise ValueError('invalid canonical base')
    for divisor in rates.values():
        for value in rates.values():
            _positive(value / divisor)
    return snapshot


def _snapshot(rows, today):
    if not isinstance(rows, list) or len(rows) != len(QUOTES):
        raise ValueError('invalid rows')
    rates = {'USD': 1}
    dates = set()
    for row in rows:
        if (not isinstance(row, dict) or row.get('base') != 'USD'
                or row.get('quote') not in QUOTES or row['quote'] in rates):
            raise ValueError('invalid quote')
        _recent(row.get('date'), today)
        dates.add(row['date'])
        rates[row['quote']] = _positive(row.get('rate'))
    if len(dates) != 1:
        raise ValueError('mixed reference dates')
    return _validate({
        'kind': 'daily_reference', 'provider': 'frankfurter', 'base': 'USD',
        'rates': rates, 'rate_date': dates.pop(), 'fetched_day': today.isoformat(),
    }, today)


def _cached(cache, today):
    raw = cache.get(CACHE)
    if raw is None:
        return None
    try:
        return _validate(json.loads(raw), today)
    except (ValueError, TypeError, OverflowError):
        return None


def _publish(cache, snapshot):
    for _ in range(3):
        publication_day = _today()
        _validate(snapshot, publication_day)
        try:
            with cache.pipeline() as transaction:
                transaction.watch(CACHE)
                current = _cached(transaction, publication_day)
                if current and current['fetched_day'] >= snapshot['fetched_day']:
                    return current, True
                transaction.multi()
                transaction.setex(CACHE, TTL, json.dumps(snapshot, allow_nan=False))
                if transaction.execute() != [True]:
                    raise ValueError('snapshot could not be persisted')
                return snapshot, False
        except WatchError:
            continue
    raise ValueError('snapshot publication contended')


def _response(payload, status=200):
    response = jsonify(payload)
    response.status_code = status
    response.headers['Cache-Control'] = 'no-store'
    return response


def _render(snapshot, base, now):
    due_day = now.date() - timedelta(days=now.hour < 8)
    return _response({
        'kind': 'daily_reference', 'provider': 'frankfurter', 'base': base,
        'rates': {quote: value / snapshot['rates'][base]
                  for quote, value in snapshot['rates'].items()},
        'rate_date': snapshot['rate_date'],
        'time_last_update': snapshot['rate_date'],
        'from_cache': True,
        'stale': snapshot['fetched_day'] < due_day.isoformat(),
    })


def daily_rates_response():
    if (set(request.args) - {'base'} or len(request.args.getlist('base')) > 1):
        return _response({'error': 'invalid_fx_query'}, 400)
    base = request.args.get('base', 'CNY').upper()
    if base not in CURRENCIES:
        return _response({'error': 'invalid_fx_base'}, 400)
    now = _now().astimezone(LOCAL_ZONE)
    try:
        snapshot = _cached(extensions.redis_client, now.date())
        if snapshot:
            return _render(snapshot, base, now)
    except Exception:
        pass
    return _response({'error': 'fx_reference_unavailable'}, 503)


def refresh_daily_reference():
    """Attempt one daily publication, only from the scheduled Beijing slot."""
    now = _now().astimezone(LOCAL_ZONE)
    if now.hour != 8 or now.minute != 0:
        return
    today = now.date()
    try:
        cache = extensions.redis_client
        previous = _cached(cache, today)
        if previous and previous['fetched_day'] == today.isoformat():
            return
        if not cache.set(GUARD + today.isoformat(), 'attempted', nx=True, ex=TTL):
            return
        response = requests.get(
            URL, params={'base': 'USD', 'quotes': ','.join(QUOTES), 'providers': 'ECB'},
            timeout=(2, 5), allow_redirects=False,
        )
        try:
            if response.status_code != 200:
                raise ValueError('upstream unavailable')
            snapshot = _snapshot(response.json(), today)
        finally:
            response.close()
        _publish(cache, snapshot)
    except Exception:
        log.warning('Frankfurter daily reference refresh failed')
