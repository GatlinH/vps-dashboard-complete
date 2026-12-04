import { renderConsoleOuterFrame } from './consoleOuterFrame.js';
import { state } from '../store/state.js';
import { LANGUAGE_PACKS, currentLanguage, t } from '../core/preferences.js';
import { escapeHtmlAttribute, escapeHtmlText as escapeHtml } from '../utils/escapeHtml.js';
import { ALL_REGIONS, UNGROUPED_REGION, encodeRegionSelection, listTargetRegions } from '../services/regionalPing.js';

export function renderDetailPingRegionOptions(metadata, selection = ALL_REGIONS) {
  const selected = encodeRegionSelection(selection);
  const chinese = currentLanguage === 'zh';
  const choices = [
    [ALL_REGIONS, chinese ? '全部地区' : 'All regions'],
    [UNGROUPED_REGION, chinese ? '未分组' : 'Ungrouped'],
    ...listTargetRegions(metadata?.targets).filter((group) => !group.ungrouped).map((group) => [{ kind: 'region', region: group.region }, `${group.region} (${group.target_count})`]),
  ];
  return choices.map(([value, label]) => {
    const encoded = encodeRegionSelection(value);
    return `<option value="${escapeHtmlAttribute(encoded)}"${encoded === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');
}

function firstText(...values) {
  for (const value of values) {
    const text = String(value ?? '').trim();
    if (text) return text;
  }
  return '—';
}

function normalizeOsLabel(value) {
  const text = firstText(value);
  if (text === '—') return text;
  return text
    .replace(/^Debian GNU\/Linux\s+/i, 'debian ')
    .replace(/^Ubuntu\s+/i, 'ubuntu ')
    .replace(/\s*\([^)]*\)\s*$/g, '')
    .trim();
}

function normalizeArchitectureLabel(value) {
  const text = firstText(value);
  if (text === '—') return text;
  const normalized = text.toLowerCase().replace(/[\s_-]/g, '');
  // Keep the kernel-reported architecture visible. AMD64/ARM64 are familiar
  // platform aliases, not a replacement for the actual reported value.
  if (normalized === 'x8664' || normalized === 'amd64') return 'x86_64 (AMD64)';
  if (normalized === 'aarch64' || normalized === 'arm64') return 'aarch64 (ARM64)';
  if (normalized === 'armv7' || normalized === 'armv7l') return 'ARMv7';
  if (normalized === 'i386' || normalized === 'i686' || normalized === 'x86') return 'x86';
  return text;
}

function renderRuntimeEnvironmentCard(server) {
  const cfg = server?.agent_config || {};
  const meta = cfg?.inventory_meta || {};
  // Labels carry their i18n key so a language switch can retranslate them in place.
  // Hardcoded label strings here stayed frozen in the render language.
  const fields = [
    ['envOs', normalizeOsLabel(server?.os || meta.os || cfg.os)],
    ['envKernel', firstText(server?.kernel_version, server?.kernel, meta.kernel_version, meta.kernel, cfg.kernel_version, cfg.kernel)],
    ['envArch', normalizeArchitectureLabel(server?.arch || meta.arch || cfg.arch)],
    ['envCpuModel', firstText(server?.cpu_model, server?.cpu_name, meta.cpu_model, meta.cpu_name, cfg.cpu_model, cfg.cpu_name)],
  ];
  return `<section class="probe-card runtime-env-card" data-i18n-aria="envRuntime" aria-label="${escapeHtmlAttribute(t('envRuntime'))}">
    <div class="probe-card-head"><h2 data-i18n="envRuntime">${t('envRuntime')}</h2><span>ENV • 01</span></div>
    <div class="runtime-env-grid">
      ${fields.map(([key, value]) => `<div class="runtime-env-field"><span data-i18n="${key}">${escapeHtml(t(key))}</span><strong>${escapeHtml(value)}</strong></div>`).join('')}
    </div>
  </section>`;
}


export function detailLoadingShell(resolvedServer = {}) {
  const serverName = escapeHtml(firstText(resolvedServer.name, t('detailDefaultNode')));
  const location = escapeHtml(firstText(resolvedServer.city, resolvedServer.region, resolvedServer.location, t('detailLocationSync')));
  const ip = escapeHtml(firstText(resolvedServer.ip, resolvedServer.public_ip, t('detailIpSync')));
  const status = escapeHtml(firstText(resolvedServer.status, t('detailStatusSync')));
  const metricLabels = ['envRuntime', 'alerts', 'resources', 'traffic'];
  const chartLabels = ['chartNetworkThroughput', 'chartPingLatency', 'chartCpuUsage', 'chartMemoryUsage'];
  return `
    <section class="detail-page-shell starship-console-page detail-loading-page">
      ${renderConsoleOuterFrame()}
      <div class="detail-page-topbar">
        <a class="detail-back-link" href="/" data-i18n="back">${t('back')}</a>
        <div class="detail-page-tools">
          <button class="theme-toggle" id="themeToggle" type="button" aria-label="${t('themeAria')}">
            <span id="themeIcon">☾</span><span id="themeLabel">${document.documentElement.getAttribute('data-theme') === 'light' ? t('daylight') : t('bridge')}</span>
          </button>
          <select class="language-select" id="languageSelect" data-i18n-aria="langAria" aria-label="${t('langAria')}">
            ${Object.entries(LANGUAGE_PACKS).map(([code, pack]) => `<option value="${code}" ${currentLanguage === code ? 'selected' : ''}>${pack.name}</option>`).join('')}
          </select>
          <div class="currency-switch detail-currency-switch">
            <button class="currency-btn ${state.currency === 'CNY' ? 'active' : ''}" data-currency="CNY">CNY</button>
            <button class="currency-btn ${state.currency === 'USD' ? 'active' : ''}" data-currency="USD">USD</button>
            <button class="currency-btn ${state.currency === 'EUR' ? 'active' : ''}" data-currency="EUR">EUR</button>
          </div>
          <div class="fx-reference-quote" id="rateDisplay"></div>
        </div>
      </div>
      <div class="detail-page-grid" id="detailPageGrid" aria-busy="true">
        <section class="fleet-detail-console detail-loading-console" data-i18n-aria="detailLoading" aria-label="${t('detailLoading')}">
          <header class="fleet-console-header detail-loading-header">
            <div class="fleet-node-identity">
              <div class="detail-loading-insignia" aria-hidden="true"></div>
              <div class="fleet-node-caption">
                <div class="fleet-micro" data-i18n="detailNodeSync">${t('detailNodeSync')}</div>
                <h1>${serverName}</h1>
                <p>${location} · ${ip} · ${status}</p>
                <span class="detail-loading-status" role="status" data-i18n="detailMetricsSync">${t('detailMetricsSync')}</span>
              </div>
            </div>
            <div class="fleet-status-bank detail-loading-status-bank" data-i18n-aria="detailStatusPlaceholder" aria-label="${t('detailStatusPlaceholder')}">
              ${['sector', 'systemCore', 'runtime', 'expiry', 'agentOnline'].map((label) => `<div><span data-i18n="${label}">${t(label)}</span><strong class="detail-loading-line"></strong></div>`).join('')}
            </div>
          </header>
          <section class="detail-health-summary detail-loading-health" data-i18n-aria="detailHealthLoading" aria-label="${t('detailHealthLoading')}">
            <div><span data-i18n="healthStatus">${t('healthStatus')}</span><strong class="detail-loading-line"></strong><em data-i18n="detailSignalsSync">${t('detailSignalsSync')}</em></div>
            <div><span data-i18n="resources">${t('resources')}</span><strong class="detail-loading-line"></strong><em data-i18n="detailAwaitSample">${t('detailAwaitSample')}</em></div>
            <div><span data-i18n="healthLink">${t('healthLink')}</span><strong class="detail-loading-line"></strong><em data-i18n="detailAwaitProbe">${t('detailAwaitProbe')}</em></div>
          </section>
          <section class="probe-observability-grid detail-loading-metrics" data-i18n-aria="detailResourcesLoading" aria-label="${t('detailResourcesLoading')}">
            ${metricLabels.map((label) => `<article class="probe-card detail-loading-metric"><div class="probe-card-head"><h2 data-i18n="${label}">${t(label)}</h2><span>SYNC</span></div><div class="detail-loading-lines"><i></i><i></i><i></i></div></article>`).join('')}
          </section>
          <main class="fleet-chart-matrix detail-loading-charts" data-i18n-aria="detailChartsLoading" aria-label="${t('detailChartsLoading')}">
            ${chartLabels.map((label) => `<article class="fleet-chart-card detail-loading-chart"><div class="fleet-chart-head"><span data-i18n="${label}">${t(label)}</span><strong class="detail-loading-line"></strong></div><div class="detail-loading-chart-wave" aria-hidden="true"></div></article>`).join('')}
          </main>
        </section>
      </div>
    </section>`;
}

export function renderDetailNotFound(serverId, escText = (v) => String(v ?? '')) {
  return `
    <section class="detail-page-shell starship-console-page">
      ${renderConsoleOuterFrame()}
      <a class="detail-back-link" href="/" data-i18n="back">${t('back')}</a>
      <div class="detail-error"><span data-i18n="detailNotFound">${t('detailNotFound')}</span>${escText(serverId)}</div>
    </section>`;
}

export function renderDetailConsole(ctx) {
  const {
    resolvedServer,
    probeRows,
    pingTargetsData,
    vpsProbeTargetsData,
    pingData,
    trafficData,
    upSeries,
    downSeries,
    displayUpSeries = upSeries,
    displayDownSeries = downSeries,
    displayCpuSeries,
    displayRamSeries,
    processMeta,
    stateServers,
    detailDays = 0,
    detailBucketMinutes = 5,
    helpers,
  } = ctx;
  const h = helpers;
  const displayPingTargetsData = pingTargetsData ?? ctx.detailCachedPingTargets;
  const targetCount = (displayPingTargetsData?.targets || []).length || 0;
  const historyLabel = detailDays === 0 ? t('rangeToday') : `${detailDays}${t('rangeDayUnit')}`;
  const sampleLabel = detailBucketMinutes === 0 ? t('rangeRealtime') : `${detailBucketMinutes}${t('rangeMinuteSampling')}`;
  const wideWindowLabel = `${detailDays}${t('rangeDayUnit')}`;
  const resourceWindowLabel = t('chartHours1');
  const resourceSampleLabel = t('chartRealtimeSampling');
  return `
    <section class="fleet-detail-console">
      <header class="fleet-console-header">
        <div class="fleet-node-identity">
          ${h.renderFleetShip()}
          <div class="fleet-node-caption">
            <div class="fleet-micro" data-i18n="nodeId">${t('nodeId')}</div>
            <h1>${escapeHtml(resolvedServer.name)}</h1>
            <p>${escapeHtml(resolvedServer.city || resolvedServer.location || 'UNKNOWN SECTOR')} · ${escapeHtml(h.maskIpForPublicDisplay(resolvedServer.ip || 'NO-IP'))}</p>
          </div>
        </div>
        <div class="fleet-status-bank">
          <div><span data-i18n="sector">${t('sector')}</span><strong>${escapeHtml(resolvedServer.city || resolvedServer.region || resolvedServer.location || 'Unknown')}</strong></div>
          <div><span data-i18n="systemCore">${t('systemCore')}</span><strong data-i18n-core-status="${escapeHtmlAttribute(resolvedServer.status || '')}">${resolvedServer.status === 'online' ? t('coreStable') : t('coreAlert')}</strong></div>
          <div><span data-i18n="runtime">${t('runtime')}</span><strong data-i18n-uptime-raw="${escapeHtmlAttribute(String(resolvedServer.uptime ?? ''))}" data-i18n-uptime-since="${escapeHtmlAttribute(String(resolvedServer.agent_key_created_at ?? ''))}">${h.formatZhDuration(resolvedServer.uptime, resolvedServer.agent_key_created_at)}</strong></div>
          <div><span data-i18n="expiry">${t('expiry')}</span><strong data-i18n-expiry-raw="${escapeHtmlAttribute(String(resolvedServer.expiry ?? ''))}">${h.formatExpiryCountdown(resolvedServer.expiry)}</strong></div>
          <div class="fleet-online ${resolvedServer.status}"><strong data-i18n-status-label="${escapeHtmlAttribute(resolvedServer.status || '')}">${h.statusLabel(resolvedServer.status)}</strong><span data-i18n-heartbeat>Agent / ${t('heartbeat')}</span></div>
        </div>
      </header>

      ${h.renderHealthSummary(resolvedServer, probeRows, displayPingTargetsData, displayCpuSeries, displayRamSeries)}

      ${h.renderRealtimeResourcePanels(resolvedServer, trafficData, upSeries, downSeries, displayCpuSeries, displayRamSeries, renderRuntimeEnvironmentCard(resolvedServer))}
      <main class="fleet-chart-matrix">
        <div class="fleet-chart-card compact-metric-card network-throughput-card chart-loading"><div class="fleet-chart-head"><span data-i18n-chart="network">${t('chartNetworkThroughput')} · ${wideWindowLabel} · ${sampleLabel}</span><strong>↑ ${h.detailRateValue(displayUpSeries, resolvedServer.net_up)} · ↓ ${h.detailRateValue(displayDownSeries, resolvedServer.net_down)}</strong></div><div class="network-legend"><i class="up"></i><span data-i18n="chartUp">${t('chartUp')}</span> <i class="down"></i><span data-i18n="chartDown">${t('chartDown')}</span></div><div class="network-chart-surface"><canvas id="detailNetworkChart"></canvas></div></div>
        <div class="fleet-chart-card compact-metric-card ping-multi-card chart-loading"><div class="fleet-chart-head"><span data-i18n-chart="ping">${t('chartPingLatency')} · ${wideWindowLabel} · ${t('chartDropLeavesGap')}</span><select class="ping-region-select" aria-label="${escapeHtmlAttribute(currentLanguage === 'zh' ? 'External PING 地区' : 'External PING region')}">${renderDetailPingRegionOptions(ctx.pingTargetsMetadata, ctx.pingRegionSelection)}</select><strong class="detail-ping-target-count">${targetCount} ${Number(targetCount) === 1 ? t('chartTargetOne') : t('chartTargets')}</strong></div><canvas id="detailPingChart"></canvas></div>
        <div class="fleet-chart-card compact-metric-card resource-mini-card chart-loading"><div class="fleet-chart-head"><span data-i18n-chart="cpu">${t('chartCpuUsage')} · ${t('chartHours1')} · ${t('chartRealtimeSampling')}</span><strong>${h.detailMetricValue(displayCpuSeries, resolvedServer.cpu_use, '%')}</strong></div><canvas id="detailCpuChart"></canvas></div>
        <div class="fleet-chart-card compact-metric-card resource-mini-card chart-loading"><div class="fleet-chart-head"><span data-i18n-chart="memory">${t('chartMemoryUsage')} · ${t('chartHours1')} · ${t('chartRealtimeSampling')}</span><strong>${h.detailMetricValue(displayRamSeries, resolvedServer.ram_use, '%')}</strong></div><canvas id="detailMemoryChart"></canvas></div>
        <div class="fleet-chart-card pseudo process-count-card compact-metric-card resource-mini-card chart-loading"><div class="fleet-chart-head"><span data-i18n-chart="process">${t('chartProcessCount')} · ${t('chartHours1')}</span><strong>${processMeta.countText}</strong></div><div class="process-count-meta"><span>${processMeta.count == null ? t('waitingAgentProcessCount') : t('processTotalsOnly')}</span><span class="process-count-latest">${processMeta.count == null ? t('noSamplesAvailable') : t('hostLevelMonitoring')}</span></div><canvas id="detailProcessCountChart"></canvas></div>
      </main>

      <section class="fleet-right-zone">
        <div class="fleet-probe-grid">
          <div class="fleet-panel fleet-starmap-panel">
            <div class="fleet-title fleet-starmap-title" data-i18n="detailStarmap">${t('detailStarmap')}</div>
            <div id="detailGlobeStarmapMount" class="detail-globe-starmap-mount"></div>
          </div>
          <div class="history-range-bar"><span class="history-range-label">${historyLabel} · ${sampleLabel}</span><div class="detail-history-range" role="group" data-i18n-aria="detailHistoryRange" aria-label="${t('detailHistoryRange')}">${[{d:0,label:t('rangeRealtime')},{d:1,label:`1${t('rangeDayUnit')}`},{d:4,label:`4${t('rangeDayUnit')}`},{d:7,label:`7${t('rangeDayUnit')}`},{d:30,label:`30${t('rangeDayUnit')}`},{d:90,label:`90${t('rangeDayUnit')}`}].map((opt) => `<button type="button" class="detail-history-btn ${((Number(detailDays)||0) === opt.d) ? 'active' : ''}" data-detail-history-days="${opt.d}">${opt.label}</button>`).join('')}</div></div>
          <div class="fleet-panel fleet-probe-table-panel">
            <div class="fleet-title"><span data-i18n="globalVpsProbeLatency">${t('globalVpsProbeLatency')}</span> <small class="fleet-title-hint" data-i18n="detailPeerDirection">${t('detailPeerDirection')}</small></div>
            <table class="fleet-table compact"><thead><tr><th data-i18n="detailPeer">${t('detailPeer')}</th><th>ms</th><th data-i18n="loss">${t('loss')} %</th><th data-i18n="detailLink">${t('detailLink')}</th></tr></thead><tbody>${h.renderGlobalVpsProbeRows(vpsProbeTargetsData || ctx.detailCachedVpsProbeTargets)}</tbody></table>
          </div>
        </div>
      </section>

      <footer class="fleet-console-footer" aria-hidden="true"></footer>
    </section>`;
}
import '../styles/detail-starfleet-console.css';
import '../styles/detail-starmap-background.css';
import '../styles/detail-mobile-layout.css';
