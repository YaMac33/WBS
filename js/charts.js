/* グラフ部品（外部ライブラリ不使用）。各グラフにツールチップと表形式の代替表示を付ける。 */
(function (global) {
  'use strict';
  const WBS = (global.WBS = global.WBS || {});
  const U = WBS.utils;
  const { el, esc } = U;

  /* ---------- ツールチップ（[data-tip] を持つ要素で共通） ---------- */
  let tip = null;
  function showTip(text, x, y) {
    if (!tip) { tip = el('<div class="chart-tip" role="presentation"></div>'); document.body.append(tip); }
    tip.textContent = text;
    tip.hidden = false;
    tip.style.left = `${Math.max(8, Math.min(x + 12, innerWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(8, y - tip.offsetHeight - 10)}px`;
  }
  const hideTip = () => { if (tip) tip.hidden = true; };
  document.addEventListener('pointermove', (event) => {
    const node = event.target.closest && event.target.closest('[data-tip]');
    if (node) showTip(node.dataset.tip, event.clientX, event.clientY);
    else if (!(event.target.closest && event.target.closest('.line-chart'))) hideTip();
  });
  document.addEventListener('focusin', (event) => {
    const node = event.target.closest('[data-tip]');
    if (!node) return hideTip();
    const r = node.getBoundingClientRect();
    showTip(node.dataset.tip, r.left, r.top);
  });
  document.addEventListener('pointerdown', hideTip);

  const legend = (series) => `<div class="legend">${series.map((s) => `<span><i class="${s.line ? 'line' : ''} ${s.dash ? 'dash' : ''}" style="--c:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
  const tableView = (headers, rows) => `<details class="chart-table"><summary>表で見る</summary><div class="table-scroll"><table class="data"><thead><tr>${headers.map((h, i) => `<th class="${i ? 'num' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i ? 'num' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  const empty = (message) => `<p class="empty-note">${esc(message)}</p>`;

  /** 横棒グラフ。series が2つ以上なら項目ごとに並べる。rows: [{label, values:[…], color?}] */
  function bars({ rows, series, format, max, labelHeader, emptyMessage }) {
    if (!rows.length) return empty(emptyMessage || 'データがありません。');
    const top = max || Math.max(...rows.flatMap((r) => r.values), 0) || 1;
    const body = rows.map((r) => `<div class="bar-row"><span class="bar-label" title="${esc(r.label)}">${esc(r.label)}</span><div class="bar-group">${r.values.map((v, i) => `<div class="bar-line" tabindex="0" data-tip="${esc(`${format(v)}\n${r.label}${series.length > 1 ? `・${series[i].name}` : ''}`)}"><span class="bar" style="width:calc((100% - 56px) * ${Math.min(1, v / top)});background:${r.color || series[i].color}"></span><span class="bar-value">${esc(format(v))}</span></div>`).join('')}</div></div>`).join('');
    return `${series.length > 1 ? legend(series) : ''}<div class="bars">${body}</div>${tableView([labelHeader, ...series.map((s) => s.name)], rows.map((r) => [r.label, ...r.values.map(format)]))}`;
  }

  /** 進捗率の折れ線グラフ（縦軸 0～100%）。series: [{name,color,dash,points:[{date,value}]}] */
  function progressLines(host, { series, day }) {
    const drawn = series.filter((s) => s.points.length);
    if (!drawn.length) { host.innerHTML = empty('日程または進捗のデータがありません。'); return; }
    const W = Math.max(280, host.clientWidth);
    const H = 240;
    const m = { left: 42, right: 16, top: 12, bottom: 28 };
    const days = drawn.flatMap((s) => s.points.map((p) => U.toDayNumber(p.date)));
    let from = Math.min(...days);
    let to = Math.max(...days);
    if (from === to) { from -= 1; to += 1; }
    const x = (n) => m.left + ((n - from) / (to - from)) * (W - m.left - m.right);
    const y = (v) => m.top + (1 - v / 100) * (H - m.top - m.bottom);
    const valueAt = (s, n) => {
      const pts = s.points;
      if (n < U.toDayNumber(pts[0].date) || n > U.toDayNumber(pts[pts.length - 1].date)) return null;
      const i = pts.findIndex((p) => U.toDayNumber(p.date) >= n);
      const b = pts[i];
      const a = pts[Math.max(0, i - 1)];
      const na = U.toDayNumber(a.date);
      const nb = U.toDayNumber(b.date);
      return na === nb ? b.value : a.value + ((b.value - a.value) * (n - na)) / (nb - na);
    };
    const ticks = Math.max(2, Math.min(6, Math.floor((W - m.left) / 100), to - from));
    const xTicks = [...new Set(Array.from({ length: ticks + 1 }, (_, i) => Math.round(from + ((to - from) * i) / ticks)))];
    const todayN = U.toDayNumber(day);
    const svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="進捗率の推移" tabindex="0">
      ${[0, 25, 50, 75, 100].map((v) => `<line class="${v ? 'grid' : 'axis'}" x1="${m.left}" x2="${W - m.right}" y1="${y(v)}" y2="${y(v)}"/><text x="${m.left - 8}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`).join('')}
      ${xTicks.map((n, i) => `<text x="${x(n)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}">${U.formatDate(U.fromDayNumber(n)).slice(to - from > 330 ? 2 : 5)}</text>`).join('')}
      ${todayN >= from && todayN <= to ? `<line class="today" x1="${x(todayN)}" x2="${x(todayN)}" y1="${m.top}" y2="${H - m.bottom}"/>` : ''}
      ${drawn.map((s) => `<polyline points="${s.points.map((p) => `${x(U.toDayNumber(p.date)).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" ${s.dash ? 'stroke-dasharray="6 4"' : ''}/>`).join('')}
      ${drawn.filter((s) => !s.dash).map((s) => { const p = s.points[s.points.length - 1]; return `<circle cx="${x(U.toDayNumber(p.date))}" cy="${y(p.value)}" r="4.5" fill="${s.color}" stroke="#fff" stroke-width="2"/>`; }).join('')}
      <line class="cross" y1="${m.top}" y2="${H - m.bottom}" hidden/></svg>`;
    host.innerHTML = `${legend([...series.map((s) => ({ ...s, line: true })), ...(todayN >= from && todayN <= to ? [{ name: '今日', color: 'var(--danger)', line: true }] : [])])}<div class="line-chart">${svg}</div>${tableView(['日付', ...series.map((s) => s.name)], xTicks.concat(todayN >= from && todayN <= to ? [todayN] : []).filter((n, i, a) => a.indexOf(n) === i).sort((a, b) => a - b).map((n) => [U.formatDate(U.fromDayNumber(n)), ...series.map((s) => { const v = s.points.length ? valueAt(s, n) : null; return v === null ? '－' : U.formatPercent(v); })]))}`;
    const node = host.querySelector('svg');
    const cross = host.querySelector('.cross');
    let focusDay = Math.min(to, Math.max(from, todayN));
    const inspect = (n, clientX, clientY) => {
      cross.removeAttribute('hidden');
      cross.setAttribute('x1', x(n));
      cross.setAttribute('x2', x(n));
      const lines = drawn.map((s) => { const v = valueAt(s, n); return v === null ? null : `${U.formatPercent(v)}　${s.name}`; }).filter(Boolean);
      showTip([U.formatDate(U.fromDayNumber(n)), ...lines].join('\n'), clientX, clientY);
    };
    const leave = () => { cross.setAttribute('hidden', ''); hideTip(); };
    node.addEventListener('pointermove', (event) => {
      const r = node.getBoundingClientRect();
      const px = ((event.clientX - r.left) / r.width) * W;
      const n = Math.round(from + ((px - m.left) / (W - m.left - m.right)) * (to - from));
      inspect(Math.min(to, Math.max(from, n)), event.clientX, event.clientY);
    });
    node.addEventListener('pointerleave', leave);
    node.addEventListener('blur', leave);
    node.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      focusDay = Math.min(to, Math.max(from, focusDay + step));
      const r = node.getBoundingClientRect();
      inspect(focusDay, r.left + (x(focusDay) / W) * r.width, r.top + 40);
    });
  }

  WBS.charts = { bars, progressLines, tableView, hideTip };
})(window);
