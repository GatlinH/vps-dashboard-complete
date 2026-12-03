import json
from datetime import datetime, timezone
from unittest.mock import Mock

import fakeredis
import pytest
import requests

import extensions


PATH = '/api/v1/exchange/rates/live'
NOW = 1796256000
CACHE = 'vps:exchange:live:v1:twelvedata:quotes'
GUARD = 'vps:exchange:live:v1:twelvedata:miss'


@pytest.fixture
def live(monkeypatch):
    monkeypatch.setenv('FX_LIVE_PROVIDER', 'twelvedata')
    monkeypatch.setenv('FX_LIVE_TWELVE_DATA_DISPLAY_AUTHORIZED', '1')
    monkeypatch.setenv('FX_LIVE_TWELVE_DATA_API_KEY', 'dummy-fixture-key')
    cache = fakeredis.FakeRedis(decode_responses=True)
    monkeypatch.setattr(extensions, 'redis_client', cache)
    transport = Mock(side_effect=lambda *args, **kwargs: Mock(
        status_code=200, json=Mock(return_value={
            'symbol': kwargs['params']['symbol'],
            'rate': '7.25' if kwargs['params']['symbol'] == 'USD/CNY' else '1.25',
            'timestamp': NOW - (10 if kwargs['params']['symbol'] == 'USD/CNY' else 20),
        })))
    monkeypatch.setattr(requests, 'get', transport)
    return cache, transport


def clock(monkeypatch, value=NOW):
    from services import live_exchange
    monkeypatch.setattr(live_exchange, 'time', lambda: value)


def unavailable(response, configured=True):
    assert response.status_code == 503
    assert response.get_json() == {'error': 'live_fx_unavailable' if configured else 'live_fx_not_configured'}
    assert response.headers['Cache-Control'] == 'no-store'


@pytest.mark.parametrize('name,value', [
    ('FX_LIVE_PROVIDER', None), ('FX_LIVE_PROVIDER', 'other'),
    ('FX_LIVE_TWELVE_DATA_DISPLAY_AUTHORIZED', None),
    ('FX_LIVE_TWELVE_DATA_DISPLAY_AUTHORIZED', 'true'),
    ('FX_LIVE_TWELVE_DATA_API_KEY', None), ('FX_LIVE_TWELVE_DATA_API_KEY', '   '),
])
def test_disabled_gate(client, live, monkeypatch, name, value):
    cache, transport = live
    if value is None:
        monkeypatch.delenv(name, raising=False)
    else:
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(cache, 'get', Mock(side_effect=AssertionError('disabled cache read')))
    unavailable(client.get(PATH), configured=False)
    transport.assert_not_called()
    cache.get.assert_not_called()


def test_conversion_provenance_and_shared_cache(client, live, monkeypatch):
    cache, transport = live
    clock(monkeypatch)
    response = client.get(PATH + '?base=CNY&symbol=GBP/USD&host=example.invalid')
    assert response.status_code == 200
    assert response.headers['Cache-Control'] == 'no-store'
    assert response.get_json() == {
        'kind': 'live', 'provider': 'twelvedata', 'base': 'USD',
        'rates': {'USD': 1, 'CNY': 7.25, 'EUR': 0.8},
        'quoted_at': datetime.fromtimestamp(NOW - 20, timezone.utc).isoformat().replace('+00:00', 'Z'),
        'expires_at': datetime.fromtimestamp(NOW + 100, timezone.utc).isoformat().replace('+00:00', 'Z'),
    }
    assert transport.call_count == 2
    for call, symbol in zip(transport.call_args_list, ['USD/CNY', 'EUR/USD']):
        assert call.args == ('https://api.twelvedata.com/exchange_rate',)
        assert call.kwargs['params'] == {'symbol': symbol, 'apikey': 'dummy-fixture-key'}
        assert call.kwargs['allow_redirects'] is False
        assert sum(call.kwargs['timeout']) <= 4
    assert 0 < cache.ttl(CACHE) <= 30
    assert 0 < cache.ttl(GUARD) <= 12
    clock(monkeypatch, NOW + 5)
    assert client.get(PATH).get_json() == response.get_json()
    assert transport.call_count == 2
    monkeypatch.setenv('FX_LIVE_TWELVE_DATA_DISPLAY_AUTHORIZED', '0')
    unavailable(client.get(PATH), configured=False)
    assert transport.call_count == 2


@pytest.mark.parametrize('field,value', [
    ('symbol', 'USD/EUR'), ('rate', 0), ('rate', -1), ('rate', True),
    ('rate', 'nan'), ('rate', 'inf'), ('rate', '1e-320'), ('rate', None),
    ('timestamp', NOW - 121), ('timestamp', NOW + 6),
    ('timestamp', str(NOW)), ('timestamp', float(NOW)), ('timestamp', True),
    ('timestamp', None),
])
def test_bad_provider_quotes(client, live, monkeypatch, field, value):
    _, transport = live
    clock(monkeypatch)
    transport.side_effect = None
    transport.return_value = Mock(status_code=200, json=Mock(return_value={
        'symbol': 'USD/CNY', 'rate': 7.25, 'timestamp': NOW, field: value,
    }))
    unavailable(client.get(PATH))


def test_pair_skew(client, live, monkeypatch):
    _, transport = live
    clock(monkeypatch)
    transport.side_effect = [Mock(status_code=200, json=Mock(return_value=quote)) for quote in [
        {'symbol': 'USD/CNY', 'rate': 7.25, 'timestamp': NOW},
        {'symbol': 'EUR/USD', 'rate': 1.25, 'timestamp': NOW - 61},
    ]]
    unavailable(client.get(PATH))


@pytest.mark.parametrize('status', [301, 302, 429, 500])
def test_provider_http_failure(client, live, monkeypatch, status):
    _, transport = live
    clock(monkeypatch)
    transport.side_effect = None
    transport.return_value = Mock(status_code=status)
    unavailable(client.get(PATH))


def test_exception_redacted_and_no_fallback(client, live, monkeypatch, caplog):
    _, transport = live
    clock(monkeypatch)
    transport.side_effect = requests.Timeout('https://api.twelvedata.com/?apikey=dummy-fixture-key')
    response = client.get(PATH)
    unavailable(response)
    assert 'dummy-fixture-key' not in response.get_data(as_text=True) + caplog.text
    assert transport.call_count == 1
    unavailable(client.get(PATH))
    assert transport.call_count == 1


def test_contention_no_network(client, live, monkeypatch):
    cache, transport = live
    clock(monkeypatch)
    cache.set(GUARD, 'busy', ex=12, nx=True)
    unavailable(client.get(PATH))
    transport.assert_not_called()


@pytest.mark.parametrize('operation', ['get', 'set', 'setex'])
def test_redis_failure(client, live, monkeypatch, operation):
    cache, transport = live
    clock(monkeypatch)
    monkeypatch.setattr(cache, operation, Mock(side_effect=ConnectionError('redis down')))
    unavailable(client.get(PATH))
    if operation != 'setex':
        transport.assert_not_called()


@pytest.mark.parametrize('cached', ['not json', '{}', '[]', '{"rates":{"USD":1,"CNY":7,"EUR":0.8}}'])
def test_invalid_cache_no_fallback(client, live, monkeypatch, cached):
    cache, transport = live
    clock(monkeypatch)
    cache.setex(CACHE, 30, cached)
    unavailable(client.get(PATH))
    transport.assert_not_called()


def test_cached_quotes_expire_without_freshness_reset(client, live, monkeypatch):
    _, transport = live
    clock(monkeypatch)
    assert client.get(PATH).status_code == 200
    clock(monkeypatch, NOW + 101)
    unavailable(client.get(PATH))
    assert transport.call_count == 2


@pytest.mark.parametrize('mutation', ['symbol', 'rate', 'future', 'skew'])
def test_cache_revalidates_source_and_conversion(client, live, monkeypatch, mutation):
    cache, transport = live
    clock(monkeypatch)
    assert client.get(PATH).status_code == 200
    quotes = json.loads(cache.get(CACHE))
    if mutation == 'symbol':
        quotes[1]['symbol'] = 'USD/EUR'
    elif mutation == 'rate':
        quotes[1]['rate'] = 0
    elif mutation == 'future':
        quotes[1]['timestamp'] = NOW + 6
    else:
        quotes[1]['timestamp'] = NOW - 100
    cache.setex(CACHE, 30, json.dumps(quotes))
    unavailable(client.get(PATH))
    assert transport.call_count == 2


@pytest.mark.parametrize('name,value', [
    ('FX_LIVE_PROVIDER', 'other'),
    ('FX_LIVE_TWELVE_DATA_DISPLAY_AUTHORIZED', '0'),
    ('FX_LIVE_TWELVE_DATA_API_KEY', ''),
])
def test_every_gate_checked_even_with_cached_quotes(client, live, monkeypatch, name, value):
    cache, transport = live
    clock(monkeypatch)
    assert client.get(PATH).status_code == 200
    monkeypatch.setenv(name, value)
    monkeypatch.setattr(cache, 'get', Mock(side_effect=AssertionError('disabled cache read')))
    unavailable(client.get(PATH), configured=False)
    cache.get.assert_not_called()
    assert transport.call_count == 2


def test_disabled_provider_does_not_read_credentials(client, live, monkeypatch):
    from services import live_exchange
    monkeypatch.setenv('FX_LIVE_PROVIDER', 'disabled')
    original_get = live_exchange.os.environ.get

    def guarded_get(name, default=None):
        assert name != 'FX_LIVE_TWELVE_DATA_API_KEY'
        return original_get(name, default)

    monkeypatch.setattr(live_exchange.os.environ, 'get', guarded_get)
    unavailable(client.get(PATH), configured=False)


@pytest.mark.parametrize('exception', [requests.ConnectTimeout, requests.ReadTimeout])
def test_bounded_wait_fails_closed(client, live, monkeypatch, exception):
    _, transport = live
    clock(monkeypatch)
    transport.side_effect = exception('provider timeout')
    unavailable(client.get(PATH))
    assert transport.call_count == 1
    assert sum(transport.call_args.kwargs['timeout']) <= 4


def test_quotes_age_during_fetch_and_are_revalidated(client, live, monkeypatch):
    from services import live_exchange
    _, transport = live
    current = [NOW]
    original_transport = transport.side_effect

    def slow_transport(*args, **kwargs):
        response = original_transport(*args, **kwargs)
        current[0] += 61
        return response

    monkeypatch.setattr(live_exchange, 'time', lambda: current[0])
    transport.side_effect = slow_transport
    unavailable(client.get(PATH))


@pytest.mark.parametrize('rate', ['1e-320', 'nan', 'inf', 0, True])
def test_invalid_inverse_rate(client, live, monkeypatch, rate):
    _, transport = live
    clock(monkeypatch)
    original_transport = transport.side_effect

    def invalid_inverse(*args, **kwargs):
        response = original_transport(*args, **kwargs)
        if kwargs['params']['symbol'] == 'EUR/USD':
            response.json.return_value['rate'] = rate
        return response

    transport.side_effect = invalid_inverse
    unavailable(client.get(PATH))


@pytest.mark.parametrize('quote', [None, [], {}, {'status': 'error', 'message': 'denied'}])
def test_provider_error_shape(client, live, monkeypatch, quote):
    _, transport = live
    clock(monkeypatch)
    transport.side_effect = None
    transport.return_value = Mock(status_code=200, json=Mock(return_value=quote))
    unavailable(client.get(PATH))
