import { t } from '../../core/preferences.js';
import { TIME_PRESETS } from './RealTimeClock.js';

export class TimeControls {
  constructor(container, onRate) {
    this.element = document.createElement('nav');
    this.element.className = 'time-control-panel';
    this.element.setAttribute('aria-label', t('solarAria'));
    this.element.style.cssText =
      'position:absolute;left:var(--solar-tc-left,12px);top:var(--solar-tc-top,12px);bottom:var(--solar-tc-bottom,auto);transform:var(--solar-tc-transform,none);width:var(--solar-tc-width,auto);max-height:var(--solar-tc-max-height,none);overflow-y:var(--solar-tc-overflow-y,visible);z-index:20;max-width:calc(100% - 24px);padding:8px;background:rgba(5,12,25,.9);color:#fff;font:12px/1.5 sans-serif;pointer-events:auto;border-radius:6px;';
    this.time = document.createElement('time');
    this.mode = document.createElement('span');
    this.status = document.createElement('div');
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    this.source = document.createElement('details');
    const summary = (this.summary = document.createElement('summary'));
    summary.textContent = t('solarSummary');
    this.source.appendChild(summary);
    const provenance = (this.provenance = document.createElement('div'));
    provenance.textContent = t('solarProvenance');
    this.source.appendChild(provenance);
    const toolbar = (this.toolbar = document.createElement('div'));
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', t('solarRateAria'));
    this.buttons = TIME_PRESETS.map(({ rate }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.rate = String(rate);
      button.textContent = this.rateLabel(rate);
      button.addEventListener('click', () => onRate(rate));
      toolbar.appendChild(button);
      return button;
    });
    const now = (this.now = document.createElement('button'));
    now.type = 'button';
    now.dataset.action = 'return-realtime';
    now.textContent = t('solarReality');
    now.addEventListener('click', () => onRate(1));
    toolbar.appendChild(now);
    this.element.append(this.time, this.mode, toolbar, this.status, this.source);
    this.stopEvent = (event) => event.stopPropagation();
    for (const event of [
      'pointerdown',
      'pointerup',
      'click',
      'dblclick',
      'wheel',
      'touchstart',
      'touchmove',
      'touchend',
    ]) {
      this.element.addEventListener(event, this.stopEvent);
    }
    container.appendChild(this.element);
    this.onLanguageChanged = () => {
      this.refreshLabels();
      if (this.latestSample) this.update(this.latestSample, this.latestStatus);
    };
    this.languageTarget = globalThis.window;
    this.languageTarget?.addEventListener?.('vps-language-changed', this.onLanguageChanged);
  }

  rateLabel(rate) {
    const key = { 86400: 'solarDay', 604800: 'solarWeek', 2592000: 'solarMonth' }[rate];
    return key ? t(key) : rate === 1 ? '1×' : String(rate);
  }

  refreshLabels() {
    this.element.setAttribute('aria-label', t('solarAria'));
    this.summary.textContent = t('solarSummary');
    this.provenance.textContent = t('solarProvenance');
    this.toolbar.setAttribute('aria-label', t('solarRateAria'));
    for (const button of this.buttons)
      button.textContent = this.rateLabel(Number(button.dataset.rate));
    this.now.textContent = t('solarReality');
  }

  update(sample, status) {
    this.latestSample = { ...sample };
    this.latestStatus = { ...status };
    const iso = new Date(sample.utcMs).toISOString();
    this.time.dateTime = iso;
    this.time.textContent =
      sample.rate === 1
        ? `${iso} UTC `
        : `${sample.jdTdb.toFixed(9)} JD TDB (${t('solarExtrapolated')}) `;
    this.mode.dataset.mode = sample.mode;
    this.mode.textContent =
      sample.rate === 1
        ? t('solarRealtime')
        : t('solarManual').replace('{rate}', this.rateLabel(sample.rate));
    for (const button of this.buttons)
      button.setAttribute('aria-pressed', String(Number(button.dataset.rate) === sample.rate));
    const applied =
      status.lastAppliedJd === null
        ? t('solarNoRecord')
        : `${status.lastAppliedJd.toFixed(9)} JD TDB / ${new Date(status.lastAppliedUtcMs).toISOString()} (${t('solarAssumed')})`;
    const phase = t(
      status.status === 'ready'
        ? 'solarReady'
        : status.status === 'error'
          ? 'solarError'
          : 'solarSync',
    );
    let reason = '';
    if (status.playbackReason) {
      const raw = status.playbackReason;
      const key = /out of range|星历范围/i.test(raw)
        ? 'solarReturnRange'
        : /loading timeout|加载超时/i.test(raw)
          ? 'solarReturnTimeout'
          : /current epoch failed/i.test(raw)
            ? 'solarReturnError'
            : 'solarReturnOther';
      reason = ` · ${t(key)}`;
    }
    const text = `${phase} · ${t('solarApplied').replace('{epoch}', applied)}${status.error ? ` · ${t('solarErrorDetail')}` : ''}${reason}`;
    this.element.dataset.error = status.error ?? '';
    this.element.dataset.playbackReason = status.playbackReason ?? '';
    if (this.status.textContent !== text) this.status.textContent = text;
    this.element.dataset.status = status.status;
    this.element.dataset.appliedJd = status.lastAppliedJd ?? '';
  }

  dispose() {
    this.languageTarget?.removeEventListener?.('vps-language-changed', this.onLanguageChanged);
    this.element.remove();
  }
}
