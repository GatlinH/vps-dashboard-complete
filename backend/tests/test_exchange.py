"""汇率 API 测试"""
from datetime import datetime
from unittest.mock import patch, MagicMock
from services import frankfurter_daily as daily


def test_get_rates_unavailable(client):
    with patch('services.frankfurter_daily.requests.get', side_effect=Exception("网络错误")):
        response = client.get('/api/v1/exchange/rates?base=CNY')
    assert response.status_code == 503
    assert response.get_json() == {'error': 'fx_reference_unavailable'}


def _daily_response():
    response = MagicMock(status_code=200)
    response.json.return_value = [
        {'date': '2026-12-03', 'base': 'USD', 'quote': quote, 'rate': rate}
        for quote, rate in {'CNY': 6.6587, 'EUR': .92362, 'GBP': .79, 'JPY': 150, 'HKD': 7.78}.items()
    ]
    return response


def test_get_rates_success(client):
    with patch.object(daily, '_now', return_value=datetime(2026, 12, 4, 8, tzinfo=daily.LOCAL_ZONE)), \
         patch('requests.get', return_value=_daily_response()):
        daily.refresh_daily_reference()
        response = client.get('/api/v1/exchange/rates?base=CNY')
    assert response.status_code == 200
    data = response.get_json()
    assert data['provider'] == 'frankfurter'
    assert data['base'] == 'CNY'
    assert data['rates']['CNY'] == 1
    assert data['rates']['USD'] == 1 / 6.6587
    assert data['rate_date'] == '2026-12-03'


def test_get_rates_cache_hit(client):
    with patch.object(daily, '_now', return_value=datetime(2026, 12, 4, 8, tzinfo=daily.LOCAL_ZONE)), \
         patch('requests.get', return_value=_daily_response()) as transport:
        daily.refresh_daily_reference()
        client.get('/api/v1/exchange/rates?base=CNY')
        response = client.get('/api/v1/exchange/rates?base=EUR')
    assert response.get_json()['from_cache'] is True
    assert response.get_json()['stale'] is False
    transport.assert_called_once()


# ──────────────────────────────────────────────────────────────────────────────
# /estimate 测试
# ──────────────────────────────────────────────────────────────────────────────

def test_estimate_with_buy_date(client):
    """使用 buy_date 成功返回估值结果"""
    payload = {
        "price": 365,
        "period": "yearly",
        "buy_date": "2026-01-01",
        "premium_percent": 20,
    }
    resp = client.post('/api/v1/exchange/estimate', json=payload)
    assert resp.status_code == 200
    data = resp.get_json()
    assert data.get('ok') is True
    d = data['data']
    assert d['price'] == 365
    assert d['period'] == 'yearly'
    assert d['total_days'] == 365
    assert d['buy_date'] == '2026-01-01'
    assert d['premium_percent'] == 20
    assert 'days_used' in d
    assert 'days_left' in d
    assert 'daily_rate' in d
    assert 'consumed_value' in d
    assert 'residual_value' in d
    assert 'suggested_price' in d
    assert 'residual_percent' in d
    assert 0 <= d['residual_percent'] <= 100


def test_estimate_with_expiry(client):
    """使用 expiry 成功，自动反推 buy_date"""
    payload = {
        "price": 30,
        "period": "monthly",
        "expiry": "2026-12-01",
    }
    resp = client.post('/api/v1/exchange/estimate', json=payload)
    assert resp.status_code == 200
    data = resp.get_json()
    assert data.get('ok') is True
    d = data['data']
    assert d['period'] == 'monthly'
    assert d['total_days'] == 30
    assert d['expiry'] == '2026-12-01'
    # buy_date 应早于 expiry 整整 30 天
    from datetime import date
    buy = date.fromisoformat(d['buy_date'])
    exp = date.fromisoformat(d['expiry'])
    assert (exp - buy).days == 30


def test_estimate_invalid_period(client):
    """非法 period 返回 400"""
    resp = client.post('/api/v1/exchange/estimate', json={
        "price": 100,
        "period": "biweekly",
        "buy_date": "2026-01-01",
    })
    assert resp.status_code == 400
    data = resp.get_json()
    assert data.get('ok') is False
    assert 'period' in data.get('error', '').lower() or 'period' in str(data)


def test_estimate_negative_price(client):
    """负数 price 返回 400"""
    resp = client.post('/api/v1/exchange/estimate', json={
        "price": -50,
        "period": "monthly",
        "buy_date": "2026-01-01",
    })
    assert resp.status_code == 400
    data = resp.get_json()
    assert data.get('ok') is False


def test_estimate_invalid_date_format(client):
    """非法日期格式返回 400"""
    resp = client.post('/api/v1/exchange/estimate', json={
        "price": 100,
        "period": "monthly",
        "buy_date": "20260101",  # 格式错误
    })
    assert resp.status_code == 400
    data = resp.get_json()
    assert data.get('ok') is False


def test_estimate_expiry_before_buy_date(client):
    """expiry 早于 buy_date 返回 400"""
    resp = client.post('/api/v1/exchange/estimate', json={
        "price": 100,
        "period": "monthly",
        "buy_date": "2026-06-01",
        "expiry": "2026-01-01",
    })
    assert resp.status_code == 400
    data = resp.get_json()
    assert data.get('ok') is False
