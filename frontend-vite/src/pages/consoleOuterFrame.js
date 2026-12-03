export function renderConsoleOuterFrame() {
  return `<div class="console-outer-frame" aria-hidden="true">
    <span class="console-outer-frame__rail console-outer-frame--rail-outer"></span>
    <span class="console-outer-frame__rail console-outer-frame--rail-inner"></span>
    <span class="console-outer-frame__corner console-outer-frame--corner-top-left"></span>
    <span class="console-outer-frame__corner console-outer-frame--corner-top-right"></span>
    <span class="console-outer-frame__corner console-outer-frame--corner-bottom-left"></span>
    <span class="console-outer-frame__corner console-outer-frame--corner-bottom-right"></span>
    <span class="console-outer-frame__tick console-outer-frame--tick-first"></span>
    <span class="console-outer-frame__tick console-outer-frame--tick-second"></span>
    <span class="console-outer-frame__tick console-outer-frame--tick-third"></span>
    <span class="console-outer-frame__side-trace console-outer-frame--side-trace-left"></span>
    <span class="console-outer-frame__side-trace console-outer-frame--side-trace-right"></span>
    <span class="console-outer-frame__top-notch"></span>
    <span class="console-outer-frame__bottom-tie"></span>
  </div>`;
}
