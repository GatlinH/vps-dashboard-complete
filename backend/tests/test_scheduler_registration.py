"""Scheduler registration policy tests."""

from unittest.mock import Mock

import pytest

from services.scheduler_registration import CRON_JOBS, INTERVAL_JOBS, register_scheduler_jobs


class _ConfigApp:
    config = {"SCHEDULER_TCP_PING_SECONDS": 7}


class _SchedulerSpy:
    def __init__(self):
        self.jobs = []

    def add_job(self, **kwargs):
        self.jobs.append(kwargs)


def _callback(_app):
    return None


@pytest.mark.parametrize('global_timezone', ['UTC', 'America/Los_Angeles'])
def test_real_scheduler_frankfurter_beijing_slot(app, monkeypatch, global_timezone):
    from datetime import datetime, timedelta, timezone
    from apscheduler.schedulers.background import BackgroundScheduler
    from apscheduler.triggers.cron import CronTrigger
    from services import scheduler as module
    from services import frankfurter_daily as daily

    class PausedScheduler(BackgroundScheduler):
        def start(self):
            super().start(paused=True)

    monkeypatch.setenv('APP_WORKER_ID', '0')
    monkeypatch.setitem(app.config, 'SCHEDULER_TIMEZONE', global_timezone)
    monkeypatch.setattr(module, 'BackgroundScheduler', PausedScheduler)
    clock = [datetime(2026, 12, 4, 8, tzinfo=daily.LOCAL_ZONE)]
    monkeypatch.setattr(daily, '_now', lambda: clock[0])
    transport = Mock(return_value=Mock(status_code=200, json=Mock(return_value=[
        {'date': '2026-12-03', 'base': 'USD', 'quote': quote, 'rate': 1}
        for quote in daily.QUOTES
    ])))
    monkeypatch.setattr(daily.requests, 'get', transport)
    scheduler = module.create_scheduler(app)
    try:
        transport.assert_not_called()
        job = scheduler.get_job('frankfurter_daily_rates')
        assert job is not None
        assert isinstance(job.trigger, CronTrigger)
        assert str(scheduler.timezone) == global_timezone
        assert str(job.trigger.timezone) == 'Asia/Shanghai'
        before = datetime(2026, 12, 4, 23, 59, 59, tzinfo=timezone.utc)
        first = job.trigger.get_next_fire_time(None, before)
        assert first == datetime(2026, 12, 5, 0, 0, tzinfo=timezone.utc)
        assert job.trigger.get_next_fire_time(first, first) == first + timedelta(days=1)
        assert job.trigger.get_next_fire_time(None, first + timedelta(minutes=1)) == first + timedelta(days=1)
        assert job.max_instances == 1
        assert job.coalesce is True
        assert 1 <= job.misfire_grace_time <= 59
        expected_ids = {
            'tcp_ping', 'fetch_probes', 'check_alerts', 'traffic_accumulate',
            'traffic_alerts', 'tg_bot_updates', 'cleanup', 'monthly_traffic_reset',
            'audit_log_cleanup', 'agent_command_cleanup', 'probe_partition_maintain',
            'storage_monitor', 'frankfurter_daily_rates',
        }
        assert {registered.id for registered in scheduler.get_jobs()} == expected_ids
        callbacks = {
            registered.id: (lambda _app, func=registered.func: func())
            for registered in scheduler.get_jobs()
        }
        register_scheduler_jobs(scheduler, app, callbacks)
        assert {registered.id for registered in scheduler.get_jobs()} == expected_ids
        assert len(scheduler.get_jobs()) == 13
        transport.assert_not_called()
        job = scheduler.get_job('frankfurter_daily_rates')
        job.func()
        job.func()
        assert transport.call_count == 1
        clock[0] += timedelta(days=1)
        job.func()
        job.func()
        assert transport.call_count == 2
    finally:
        scheduler.shutdown(wait=False)


def test_non_primary_worker_does_not_start_scheduler_or_fetch(app, monkeypatch):
    from services import scheduler as module
    from services import frankfurter_daily as daily

    monkeypatch.setenv('APP_WORKER_ID', '1')
    constructor = Mock()
    transport = Mock()
    monkeypatch.setattr(module, 'BackgroundScheduler', constructor)
    monkeypatch.setattr(daily.requests, 'get', transport)
    assert module.create_scheduler(app) is None
    constructor.assert_not_called()
    transport.assert_not_called()


def test_registration_has_unique_complete_job_ids():
    ids = [item[0] for item in INTERVAL_JOBS] + [item[0] for item in CRON_JOBS]
    assert set(ids) == {
        'tcp_ping', 'fetch_probes', 'check_alerts', 'traffic_accumulate',
        'traffic_alerts', 'tg_bot_updates', 'cleanup', 'monthly_traffic_reset',
        'audit_log_cleanup', 'agent_command_cleanup', 'probe_partition_maintain',
        'storage_monitor', 'frankfurter_daily_rates',
    }
    assert len(ids) == len(set(ids))


def test_interval_can_be_overridden_without_changing_registration_code():
    scheduler = _SchedulerSpy()
    callbacks = {
        item[0]: _callback
        for item in (*INTERVAL_JOBS, *CRON_JOBS)
    }

    register_scheduler_jobs(scheduler, _ConfigApp(), callbacks)

    tcp_job = next(job for job in scheduler.jobs if job["id"] == "tcp_ping")
    assert int(tcp_job["trigger"].interval.total_seconds()) == 7
    assert tcp_job["misfire_grace_time"] == 10


def test_invalid_interval_falls_back_to_positive_default():
    class App:
        config = {"SCHEDULER_TCP_PING_SECONDS": 0}

    scheduler = _SchedulerSpy()
    callbacks = {
        item[0]: _callback
        for item in (*INTERVAL_JOBS, *CRON_JOBS)
    }

    register_scheduler_jobs(scheduler, App(), callbacks)

    tcp_job = next(job for job in scheduler.jobs if job["id"] == "tcp_ping")
    assert int(tcp_job["trigger"].interval.total_seconds()) == 1
