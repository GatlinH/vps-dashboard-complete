"""Daily reference contract exercised through the application's real Flask route."""
import json
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timezone
from threading import Event
from unittest.mock import Mock, patch

import fakeredis
import pytest
from redis.exceptions import WatchError
import extensions
import api.exchange as exchange_module
from services import frankfurter_daily as daily


PATH = '/api/v1/exchange/rates'
VALUES = {'CNY': 6.6587, 'EUR': .92362, 'GBP': .79, 'JPY': 150.0, 'HKD': 7.78}


def rows():
    return [{'date': '2026-12-03', 'base': 'USD', 'quote': quote, 'rate': rate}
            for quote, rate in VALUES.items()]


def test_real_route_daily_reference_contract(client, monkeypatch):
    cache = fakeredis.FakeRedis(decode_responses=True)
    monkeypatch.setattr(extensions, 'redis_client', cache)
    if hasattr(exchange_module, 'redis_client'):
        monkeypatch.setattr(exchange_module, 'redis_client', cache)
    class FixedDate(date):
        @classmethod
        def today(cls):
            return cls(2026, 12, 4)
    monkeypatch.setattr(exchange_module, 'date', FixedDate)
    monkeypatch.setattr(daily, '_today', lambda: FixedDate.today())
    monkeypatch.setattr(daily, '_now', lambda: datetime(2026, 12, 4, 8, tzinfo=daily.LOCAL_ZONE))
    response = Mock(status_code=200)
    response.json.return_value = rows()
    with patch('requests.get', return_value=response):
        daily.refresh_daily_reference()
        result = client.get(PATH)
    assert result.status_code == 200
    data = result.get_json()
    assert data.get('provider') == 'frankfurter'
    assert data.get('kind') == 'daily_reference'
    assert data['rate_date'] == data['time_last_update'] == '2026-12-03'
    assert data['rates']['USD'] == 1 / VALUES['CNY']


@pytest.fixture
def feed(monkeypatch):
    cache = extensions.redis_client
    assert isinstance(cache, fakeredis.FakeRedis)
    now = [date(2026, 12, 4)]
    monkeypatch.setattr(daily, '_now', lambda: datetime.combine(now[0], time(8), daily.LOCAL_ZONE))
    transport = Mock(side_effect=lambda *args, **kwargs: Mock(
        status_code=200, json=Mock(return_value=rows())))
    monkeypatch.setattr(daily.requests, 'get', transport)
    return cache, transport, now


def unavailable(response):
    assert response.status_code == 503
    assert response.get_json() == {'error': 'fx_reference_unavailable'}
    assert response.headers['Cache-Control'] == 'no-store'


def test_empty_get_is_read_only_even_with_ready_provider(client, feed):
    cache, transport, _ = feed
    responses = [client.get(PATH) for _ in range(3)]
    assert [response.status_code for response in responses] == [503, 503, 503]
    transport.assert_not_called()
    assert cache.get(daily.CACHE) is None
    assert not cache.keys(daily.GUARD + '*')


def test_get_never_guards_or_publishes_and_read_failure_is_503(client, feed, monkeypatch):
    cache, transport, now = feed
    daily.refresh_daily_reference()
    transport.reset_mock()
    writes = Mock(side_effect=AssertionError('HTTP must not write'))
    monkeypatch.setattr(cache, 'set', writes)
    monkeypatch.setattr(cache, 'pipeline', writes)
    monkeypatch.setattr(daily, '_publish', writes)
    for base in daily.CURRENCIES:
        assert client.get(PATH + '?base=' + base).get_json()['from_cache'] is True
    now[0] = date(2026, 12, 5)
    assert client.get(PATH).get_json()['stale'] is True
    monkeypatch.setattr(cache, 'get', Mock(side_effect=RuntimeError('read offline')))
    unavailable(client.get(PATH))
    writes.assert_not_called()
    transport.assert_not_called()


@pytest.mark.parametrize('hour,minute,second', [(0, 0, 0), (7, 59, 59), (8, 1, 0), (16, 0, 0)])
def test_off_slot_job_neither_guards_nor_fetches(client, feed, monkeypatch, hour, minute, second):
    cache, transport, _ = feed
    monkeypatch.setattr(daily, '_now', lambda: datetime(
        2026, 12, 4, hour, minute, second, tzinfo=daily.LOCAL_ZONE))
    guard = Mock(wraps=cache.set)
    publication = Mock(wraps=daily._publish)
    monkeypatch.setattr(cache, 'set', guard)
    monkeypatch.setattr(daily, '_publish', publication)
    daily.refresh_daily_reference()
    unavailable(client.get(PATH))
    guard.assert_not_called()
    publication.assert_not_called()
    transport.assert_not_called()


def test_stale_tracks_due_slot_not_midnight_or_provider_weekend(client, feed, monkeypatch):
    cache, transport, now = feed
    daily.refresh_daily_reference()
    original = cache.get(daily.CACHE)
    clock = [datetime(2026, 12, 5, 7, 59, 59, tzinfo=daily.LOCAL_ZONE)]
    monkeypatch.setattr(daily, '_now', lambda: clock[0])
    assert client.get(PATH).get_json()['stale'] is False
    for minute in [0, 1]:
        clock[0] = datetime(2026, 12, 5, 8, minute, tzinfo=daily.LOCAL_ZONE)
        assert client.get(PATH).get_json()['stale'] is True
    assert cache.get(daily.CACHE) == original
    assert transport.call_count == 1
    daily.refresh_daily_reference()
    assert transport.call_count == 1
    clock[0] = datetime(2026, 12, 5, 8, 0, tzinfo=daily.LOCAL_ZONE)
    daily.refresh_daily_reference()
    response = client.get(PATH).get_json()
    assert response['stale'] is False
    assert response['rate_date'] == response['time_last_update'] == '2026-12-03'
    assert transport.call_count == 2


def test_in_slot_attempt_can_finish_after_slot(client, feed, monkeypatch):
    cache, transport, _ = feed
    clock = [datetime(2026, 12, 4, 8, 0, 59, tzinfo=daily.LOCAL_ZONE)]
    monkeypatch.setattr(daily, '_now', lambda: clock[0])

    def finish_later(*args, **kwargs):
        clock[0] = datetime(2026, 12, 4, 8, 1, tzinfo=daily.LOCAL_ZONE)
        return Mock(status_code=200, json=Mock(return_value=rows()))

    transport.side_effect = finish_later
    daily.refresh_daily_reference()
    daily.refresh_daily_reference()
    assert client.get(PATH).get_json()['stale'] is False
    assert json.loads(cache.get(daily.CACHE))['fetched_day'] == '2026-12-04'
    transport.assert_called_once()


def test_failure_log_is_bounded_and_does_not_expose_exception(client, feed, caplog):
    _, transport, _ = feed
    transport.side_effect = RuntimeError('secret-provider-token' * 1000)
    daily.refresh_daily_reference()
    daily.refresh_daily_reference()
    unavailable(client.get(PATH))
    records = [record for record in caplog.records if record.name == daily.__name__]
    assert len(records) == 1
    assert len(records[0].getMessage()) < 150
    assert 'secret-provider-token' not in records[0].getMessage()
    assert records[0].exc_info is None
    transport.assert_called_once()


def test_fixed_request_all_bases_shared_across_clients(client, app, feed):
    cache, transport, _ = feed
    daily.refresh_daily_reference()
    for base in daily.CURRENCIES:
        response = app.test_client().get(PATH + '?base=' + base)
        assert response.status_code == 200
        values = {'USD': 1, **VALUES}
        assert response.get_json() == {
            'kind': 'daily_reference', 'provider': 'frankfurter', 'base': base,
            'rates': {quote: value / values[base] for quote, value in values.items()},
            'rate_date': '2026-12-03', 'time_last_update': '2026-12-03',
            'from_cache': True, 'stale': False,
        }
        assert response.headers['Cache-Control'] == 'no-store'
    transport.assert_called_once_with(
        'https://api.frankfurter.dev/v2/rates',
        params={'base': 'USD', 'quotes': 'CNY,EUR,GBP,JPY,HKD', 'providers': 'ECB'},
        timeout=(2, 5), allow_redirects=False)
    assert cache.ttl(daily.GUARD + '2026-12-04') > 86400


def test_atomic_guard_is_nx_and_not_released_on_failure(client, feed, monkeypatch):
    cache, transport, _ = feed
    atomic = Mock(wraps=cache.set)
    monkeypatch.setattr(cache, 'set', atomic)
    transport.side_effect = RuntimeError('offline')
    for base in daily.CURRENCIES:
        daily.refresh_daily_reference()
        unavailable(client.get(PATH + '?base=' + base))
    assert transport.call_count == 1
    assert atomic.call_count == len(daily.CURRENCIES)
    for call in atomic.call_args_list:
        assert call.args == (daily.GUARD + '2026-12-04', 'attempted')
        assert call.kwargs == {'nx': True, 'ex': daily.TTL}


def test_other_worker_holds_guard(client, feed):
    cache, transport, _ = feed
    cache.set(daily.GUARD + '2026-12-04', 'attempted', ex=daily.TTL, nx=True)
    daily.refresh_daily_reference()
    unavailable(client.get(PATH))
    transport.assert_not_called()


def test_competing_workers_share_atomic_attempt(app, feed, monkeypatch):
    _, transport, _ = feed
    server = fakeredis.FakeServer()
    first_cache = fakeredis.FakeRedis(server=server, decode_responses=True)
    second_cache = fakeredis.FakeRedis(server=server, decode_responses=True)
    monkeypatch.setattr(extensions, 'redis_client', first_cache)
    started, release = Event(), Event()
    def delayed(*args, **kwargs):
        started.set()
        assert release.wait(3)
        return Mock(status_code=200, json=Mock(return_value=rows()))
    transport.side_effect = delayed
    with ThreadPoolExecutor(max_workers=1) as executor:
        first = executor.submit(daily.refresh_daily_reference)
        try:
            assert started.wait(3)
            monkeypatch.setattr(extensions, 'redis_client', second_cache)
            daily.refresh_daily_reference()
            unavailable(app.test_client().get(PATH + '?base=EUR'))
        finally:
            release.set()
        first.result(timeout=3)
    assert app.test_client().get(PATH + '?base=GBP').get_json()['from_cache'] is True
    assert transport.call_count == 1


def test_late_previous_day_cannot_replace_newer_snapshot(app, feed):
    cache, transport, now = feed
    started, release = Event(), Event()

    def delayed(*args, **kwargs):
        if now[0] == date(2026, 12, 4):
            started.set()
            assert release.wait(10)
            source_date, cny = '2026-12-03', 6.6
        else:
            source_date, cny = '2026-12-04', 6.7
        quotes = [{**row, 'date': source_date,
                   'rate': cny if row['quote'] == 'CNY' else row['rate']}
                  for row in rows()]
        return Mock(status_code=200, json=Mock(return_value=quotes))

    transport.side_effect = delayed
    with ThreadPoolExecutor(max_workers=1) as executor:
        old = executor.submit(daily.refresh_daily_reference)
        try:
            assert started.wait(10)
            assert cache.get(daily.GUARD + '2026-12-04') == 'attempted'
            now[0] = date(2026, 12, 5)
            daily.refresh_daily_reference()
            newer = app.test_client().get(PATH + '?base=USD')
            assert newer.status_code == 200
            data = newer.get_json()
            assert (data['rate_date'], data['rates']['CNY'], data['stale']) == (
                '2026-12-04', 6.7, False)
        finally:
            release.set()
        old.result(timeout=10)

    latest = app.test_client().get(PATH + '?base=USD')
    assert latest.status_code == 200
    data = latest.get_json()
    assert (data['rate_date'], data['rates']['CNY'], data['stale']) == (
        '2026-12-04', 6.7, False)
    assert data['from_cache'] is True
    assert transport.call_count == 2


@pytest.mark.parametrize('method', ['get', 'set'])
def test_redis_outage_fails_closed_before_network(client, feed, monkeypatch, method):
    cache, transport, _ = feed
    monkeypatch.setattr(cache, method, Mock(side_effect=RuntimeError('redis offline')))
    daily.refresh_daily_reference()
    daily.refresh_daily_reference()
    unavailable(client.get(PATH))
    unavailable(client.get(PATH))
    transport.assert_not_called()


@pytest.mark.parametrize('failure', [RuntimeError('redis offline'), WatchError('contended'), False])
def test_failed_persistence_does_not_retry(client, feed, monkeypatch, failure):
    cache, transport, _ = feed
    pipeline = cache.pipeline
    executions = Mock()

    def failing_pipeline(*args, **kwargs):
        transaction = pipeline(*args, **kwargs)
        execute = Mock(side_effect=failure) if isinstance(failure, Exception) else Mock(return_value=[failure])
        executions.attach_mock(execute, 'execute')
        monkeypatch.setattr(transaction, 'execute', execute)
        return transaction

    monkeypatch.setattr(cache, 'pipeline', failing_pipeline)
    daily.refresh_daily_reference()
    daily.refresh_daily_reference()
    unavailable(client.get(PATH))
    unavailable(client.get(PATH))
    assert transport.call_count == 1
    assert len(executions.mock_calls) == (3 if isinstance(failure, WatchError) else 1)
    assert cache.get(daily.CACHE) is None


def test_publication_rechecks_snapshot_after_watch_conflict(client, feed, monkeypatch):
    cache, transport, now = feed
    pipeline = cache.pipeline
    now[0] = date(2026, 12, 5)
    newer = daily._snapshot([{**row, 'date': '2026-12-04',
                              'rate': 6.7 if row['quote'] == 'CNY' else row['rate']}
                             for row in rows()], now[0])
    transactions = []

    def racing_pipeline(*args, **kwargs):
        transaction = pipeline(*args, **kwargs)
        transactions.append(transaction)
        execute = transaction.execute

        def concurrent_publish():
            cache.set(daily.CACHE, json.dumps(newer), ex=daily.TTL)
            return execute()

        if len(transactions) == 1:
            monkeypatch.setattr(transaction, 'execute', concurrent_publish)
        return transaction

    monkeypatch.setattr(cache, 'pipeline', racing_pipeline)
    daily.refresh_daily_reference()
    data = client.get(PATH + '?base=USD').get_json()
    assert (data['rate_date'], data['rates']['CNY'], data['stale']) == (
        '2026-12-04', 6.7, False)
    assert json.loads(cache.get(daily.CACHE)) == newer
    assert len(transactions) == 2
    assert transport.call_count == 1


def test_publication_failure_preserves_stale_fallback(client, feed, monkeypatch):
    cache, transport, now = feed
    daily.refresh_daily_reference()
    assert client.get(PATH).status_code == 200
    original = cache.get(daily.CACHE)
    now[0] = date(2026, 12, 5)
    monkeypatch.setattr(cache, 'pipeline', Mock(side_effect=RuntimeError('redis offline')))
    for _ in range(2):
        daily.refresh_daily_reference()
        response = client.get(PATH)
        assert response.status_code == 200
        data = response.get_json()
        assert data['stale'] is True
        assert data['from_cache'] is True
        assert data['rate_date'] == '2026-12-03'
    assert cache.get(daily.CACHE) == original
    assert transport.call_count == 2


def test_rollover_failure_keeps_source_date_then_recovers_next_day(client, feed):
    cache, transport, now = feed
    daily.refresh_daily_reference()
    assert client.get(PATH).get_json()['stale'] is False
    now[0] = date(2026, 12, 5)
    transport.side_effect = RuntimeError('offline')
    for _ in range(2):
        daily.refresh_daily_reference()
        response = client.get(PATH).get_json()
        assert response['stale'] is True
        assert response['rate_date'] == response['time_last_update'] == '2026-12-03'
        assert response['from_cache'] is True
    assert transport.call_count == 2
    now[0] = date(2026, 12, 6)
    transport.side_effect = lambda *args, **kwargs: Mock(status_code=200, json=Mock(return_value=rows()))
    daily.refresh_daily_reference()
    assert client.get(PATH).get_json()['stale'] is False
    assert transport.call_count == 3
    now[0] = date(2026, 12, 11)
    transport.side_effect = RuntimeError('offline')
    unavailable(client.get(PATH))


def test_beijing_slot_not_midnight_or_utc_eight(client, feed, monkeypatch):
    _, transport, _ = feed
    instants = [datetime(2026, 12, 3, 15, 59, tzinfo=timezone.utc)]
    monkeypatch.setattr(daily, '_now', lambda: instants[0])
    for instant in [datetime(2026, 12, 3, 15, 59, tzinfo=timezone.utc),
                    datetime(2026, 12, 3, 16, 0, tzinfo=timezone.utc),
                    datetime(2026, 12, 3, 23, 59, 59, tzinfo=timezone.utc)]:
        instants[0] = instant
        daily.refresh_daily_reference()
        unavailable(client.get(PATH))
    transport.assert_not_called()
    instants[0] = datetime(2026, 12, 4, 0, 0, 59, tzinfo=timezone.utc)
    daily.refresh_daily_reference()
    assert client.get(PATH).get_json()['stale'] is False
    for hour, minute in [(0, 1), (8, 0)]:
        instants[0] = datetime(2026, 12, 4, hour, minute, tzinfo=timezone.utc)
        daily.refresh_daily_reference()
    assert transport.call_count == 1


@pytest.mark.parametrize('bad', [None, {}, [], rows()[:-1], rows() + rows()[:1],
    [rows()[0]] * 5,
    [{**row, 'base': 'EUR'} for row in rows()],
    [{**row, 'quote': 'AUD'} for row in rows()],
    [{**row, 'date': '2026-12-05'} for row in rows()],
    [{**row, 'date': '2026-11-26'} for row in rows()],
    [{**row, 'date': '20261203'} for row in rows()],
    [{**row, 'date': '2026-12-03T00:00:00Z'} for row in rows()],
    [{**rows()[0], 'date': '2026-12-02'}] + rows()[1:],
    *[[{**rows()[0], 'rate': value}] + rows()[1:]
      for value in [True, False, None, '6.65', 0, -1, float('nan'), float('inf'), 1e-320]],
])
def test_invalid_upstream_rejected_without_estimates_or_retry(client, feed, bad):
    cache, transport, _ = feed
    transport.side_effect = None
    transport.return_value = Mock(status_code=200, json=Mock(return_value=bad))
    daily.refresh_daily_reference()
    daily.refresh_daily_reference()
    unavailable(client.get(PATH))
    unavailable(client.get(PATH))
    assert transport.call_count == 1
    assert cache.get(daily.CACHE) is None


@pytest.mark.parametrize('status', [301, 302, 401, 429, 500])
def test_http_failures_never_retry(client, feed, status):
    _, transport, _ = feed
    transport.side_effect = None
    transport.return_value = Mock(status_code=status)
    daily.refresh_daily_reference()
    daily.refresh_daily_reference()
    unavailable(client.get(PATH))
    unavailable(client.get(PATH))
    assert transport.call_count == 1
    transport.return_value.json.assert_not_called()
    transport.return_value.close.assert_called_once()


@pytest.mark.parametrize('change', [
    {'provider': 'twelvedata'}, {'provider': 'open.er-api.com'},
    {'base': 'EUR'}, {'kind': 'live'}, {'rate_date': '2026-11-26'},
    {'rate_date': '2026-12-05'}, {'rate_date': '2026-12-03T00:00:00Z'},
    {'fetched_day': '2026-12-05'}, {'rates': {'USD': 1}},
    {'rates': {'USD': True, **VALUES}}, {'rates': {'USD': 2, **VALUES}},
    {'rates': {'USD': 1, **VALUES, 'CNY': float('nan')}},
])
def test_canonical_cache_is_revalidated(client, feed, change):
    cache, transport, _ = feed
    daily.refresh_daily_reference()
    assert client.get(PATH).status_code == 200
    snapshot = json.loads(cache.get(daily.CACHE))
    snapshot.update(deepcopy(change))
    cache.set(daily.CACHE, json.dumps(snapshot))
    unavailable(client.get(PATH))
    assert transport.call_count == 1


def test_legacy_cache_cannot_supply_fallback(client, feed):
    cache, transport, _ = feed
    cache.set('vps:exchange:CNY', json.dumps({'rates': {'CNY': 1, 'USD': .138}}))
    cache.set(daily.CACHE, '{not-json')
    transport.side_effect = RuntimeError('offline')
    daily.refresh_daily_reference()
    unavailable(client.get(PATH))
    transport.assert_called_once()


def test_invalid_new_response_preserves_valid_stale_snapshot(client, feed):
    cache, transport, now = feed
    daily.refresh_daily_reference()
    assert client.get(PATH).status_code == 200
    original = cache.get(daily.CACHE)
    now[0] = date(2026, 12, 7)
    transport.side_effect = None
    transport.return_value = Mock(status_code=200, json=Mock(return_value=rows()[:-1]))
    for _ in range(2):
        daily.refresh_daily_reference()
        response = client.get(PATH)
        assert response.status_code == 200
        assert response.get_json()['stale'] is True
        assert response.get_json()['rate_date'] == '2026-12-03'
    assert cache.get(daily.CACHE) == original
    assert transport.call_count == 2


def test_malformed_json_still_consumes_attempt(client, feed):
    _, transport, _ = feed
    transport.side_effect = None
    transport.return_value = Mock(status_code=200, json=Mock(side_effect=ValueError('bad JSON')))
    daily.refresh_daily_reference()
    daily.refresh_daily_reference()
    unavailable(client.get(PATH))
    unavailable(client.get(PATH))
    assert transport.call_count == 1
    transport.return_value.close.assert_called_once()


@pytest.mark.parametrize('query', ['base=AUD', 'base=', 'base=USD&base=CNY',
    'symbol=EUR/USD', 'providers=other', 'host=example.invalid', 'apikey=ignored'])
def test_invalid_query_never_contacts_provider(client, feed, query):
    _, transport, _ = feed
    assert client.get(PATH + '?' + query).status_code == 400
    transport.assert_not_called()


def test_retired_live_route_has_no_transport(client, feed):
    _, transport, _ = feed
    assert client.get(PATH + '/live').status_code == 404
    transport.assert_not_called()
