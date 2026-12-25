/* 工数・進捗分析画面（工数差異・進捗推移・基準計画との比較・進捗履歴） */
(function (global) {
  'use strict';
  const WBS = global.WBS;
  const { model: M, utils: U, store, charts } = WBS;
  const { esc, icon, $, $$ } = U;
  const { kpi, PLAN, ACTUAL } = WBS.dashboard;
  let scopeId = '';
  let onlyChanged = true;
  let historyLimit = 50;

  const signClass = (n) => (n > 0 ? 'late-text' : n < 0 ? 'good-text' : '');
  const dayDiff = (n) => (n === null ? '－' : n === 0 ? '±0日' : `${n > 0 ? '+' : ''}${n}日`);

  function render(host) {
    const project = store.current();
    const { rows, roots, leaves, total, list, day } = M.calc(project);
    if (scopeId && !(rows.has(scopeId) && rows.get(scopeId).depth === 1)) scopeId = '';
    const inScope = (r) => !scopeId || r.id === scopeId || r.ancestors.some((a) => a.id === scopeId);
    const scoped = scopeId ? rows.get(scopeId) : total;
    const nodes = list.filter((r) => inScope(r) && (r.isParent || r.depth === 1));
    const comparison = M.compareBaseline(project);
    const compared = comparison && comparison.filter((c) => (c.row ? inScope(c.row) : !scopeId));
    const changed = compared && compared.filter((c) => c.type !== 'same');
    const shown = compared && (onlyChanged ? changed : compared);
    const history = project.progressHistory.filter((h) => !scopeId || (rows.has(h.taskId) && inScope(rows.get(h.taskId)))).slice().sort((a, b) => (a.at < b.at ? 1 : -1));
    const groups = scopeId && scoped.children && scoped.children.length ? scoped.children : scopeId ? [scoped] : roots;

    host.innerHTML = `
      <div class="page-head"><div><h1>工数・進捗分析</h1><p>工数差異 ＝ 実績工数 ＋ 残工数 － 想定工数</p></div><label class="inline-field">対象<select id="scope"><option value="">プロジェクト全体</option>${roots.map((r) => `<option value="${esc(r.id)}" ${r.id === scopeId ? 'selected' : ''}>${esc(r.wbsId)} ${esc(r.name)}</option>`).join('')}</select></label></div>
      <div class="kpis five">
        ${kpi('想定工数', U.formatEffort(scoped.estimatedEffort), '人日')}
        ${kpi('実績工数', U.formatEffort(scoped.actualEffort), '人日')}
        ${kpi('残工数', U.formatEffort(scoped.remainingEffort), '人日')}
        ${kpi('完了見込み工数', U.formatEffort(scoped.forecastEffort), '人日', '実績 ＋ 残')}
        ${kpi('工数差異', U.formatSigned(scoped.effortVariance), '人日', scoped.effortVariance > 0 ? '想定を超過する見込み' : scoped.effortVariance < 0 ? '想定より少ない見込み' : '想定どおり', scoped.effortVariance > 0 ? 'late' : '')}
      </div>
      <section class="card"><h2>進捗率の推移</h2><p class="card-note">現在：予定 ${U.formatPercent(scoped.plannedProgress)} ／ 実績 ${U.formatPercent(scoped.progress)}（差 ${U.formatSigned(scoped.progress - scoped.plannedProgress)}ポイント）。過去の値は進捗履歴と現在の想定工数から計算しています。</p><div id="trend"></div></section>
      <div class="grid-2">
        <section class="card"><h2>予定進捗率と実績進捗率</h2>${charts.bars({ labelHeader: '分類', max: 100, format: U.formatPercent, series: [{ name: '予定', color: PLAN }, { name: '実績', color: ACTUAL }], rows: groups.map((r) => ({ label: r.name, values: [r.plannedProgress, r.progress] })) })}</section>
        <section class="card"><h2>想定工数と完了見込み工数（人日）</h2>${charts.bars({ labelHeader: '分類', format: U.formatEffort, series: [{ name: '想定', color: PLAN }, { name: '完了見込み', color: ACTUAL }], rows: groups.map((r) => ({ label: r.name, values: [r.estimatedEffort, r.forecastEffort] })) })}</section>
      </div>
      <section class="card flush"><div class="card-head"><h2>分類別の工数と進捗</h2></div><div class="table-scroll"><table class="data" id="effort-table"><thead><tr><th>WBS ID</th><th>分類</th><th class="num">想定工数</th><th class="num">実績工数</th><th class="num">残工数</th><th class="num">完了見込み</th><th class="num">工数差異</th><th class="num">予定進捗率</th><th class="num">実績進捗率</th></tr></thead>
        <tbody>${nodes.map((r) => effortRow(r.wbsId, `<span class="indent-${r.depth}">${esc(r.name)}</span>`, r)).join('') || '<tr><td colspan="9">タスクがありません。</td></tr>'}</tbody><tfoot>${effortRow('', '合計', scoped)}</tfoot></table></div></section>
      <section class="card flush" id="baseline"><div class="card-head"><div><h2>基準計画との比較</h2><p class="card-note">${project.baseline ? `基準計画：${U.formatDateTime(project.baseline.setAt)} に設定。予定を変更しても基準計画は変わりません。` : '基準計画は未設定です。現在の開始予定日・終了予定日・想定工数を、比較の基準として保存できます。'}</p></div>
        <div class="button-row">${project.baseline ? `<label class="check-label"><input type="checkbox" id="only-changed" ${onlyChanged ? 'checked' : ''}>差異のみ表示</label>` : ''}<button type="button" class="btn ${project.baseline ? '' : 'primary'}" data-act="baseline" ${project.tasks.length ? '' : 'disabled'}>${icon('flag')}${project.baseline ? '基準計画を更新' : '基準計画を設定'}</button></div></div>
        ${shown ? (shown.length ? `<div class="table-scroll"><table class="data"><thead><tr><th>WBS ID</th><th>タスク</th><th>基準 開始</th><th>現在 開始</th><th class="num">差</th><th>基準 終了</th><th>現在 終了</th><th class="num">差</th><th class="num">基準 工数</th><th class="num">現在 工数</th><th class="num">差</th></tr></thead><tbody>${shown.map(baselineRow).join('')}</tbody></table></div>` : '<p class="empty-note">基準計画からの変更はありません。</p>') : ''}</section>
      <section class="card flush"><div class="card-head"><h2>進捗率の更新履歴（${history.length}件）</h2></div>
        ${history.length ? `<div class="table-scroll"><table class="data" id="history-table"><thead><tr><th>更新日時</th><th>対象タスク</th><th class="num">更新前</th><th class="num">更新後</th></tr></thead><tbody>${history.slice(0, historyLimit).map((h) => { const r = rows.get(h.taskId); return `<tr><td>${U.formatDateTime(h.at)}</td><td>${r ? `${esc(r.wbsId)} ${esc(r.name)}` : `${esc(h.taskName)}（削除済み）`}</td><td class="num">${U.formatPercent(h.before)}</td><td class="num">${U.formatPercent(h.after)}</td></tr>`; }).join('')}</tbody></table></div>${history.length > historyLimit ? '<button type="button" class="btn ghost more" data-act="more">さらに表示</button>' : ''}` : '<p class="empty-note">進捗率を更新すると、ここに履歴が残ります。</p>'}</section>`;

    const { planned, actual } = leaves.length ? M.progressSeries(project, scopeId || null) : { planned: [], actual: [] };
    charts.progressLines($('#trend', host), { day, series: [{ name: '予定', color: PLAN, dash: true, points: planned }, { name: '実績', color: ACTUAL, points: actual }] });
    $('#scope', host).addEventListener('change', (event) => { scopeId = event.target.value; render(host); $('#scope', host).focus(); });
    const only = $('#only-changed', host);
    if (only) only.addEventListener('change', () => { onlyChanged = only.checked; render(host); });
    $$('[data-act]', host).forEach((b) => b.addEventListener('click', () => { if (b.dataset.act === 'more') { historyLimit += 200; render(host); } else setBaseline(); }));
  }
  const effortRow = (id, name, r) => `<tr><td>${esc(id)}</td><td>${name}</td><td class="num">${U.formatEffort(r.estimatedEffort)}</td><td class="num">${U.formatEffort(r.actualEffort)}</td><td class="num">${U.formatEffort(r.remainingEffort)}</td><td class="num">${U.formatEffort(r.forecastEffort)}</td><td class="num ${signClass(r.effortVariance)}">${U.formatSigned(r.effortVariance)}</td><td class="num">${U.formatPercent(r.plannedProgress)}</td><td class="num">${U.formatPercent(r.progress)}</td></tr>`;
  function baselineRow({ type, row, base, startDiff, endDiff, effortDiff }) {
    const b = base || {};
    const mark = type === 'added' ? '<span class="chip in_progress">追加</span>' : type === 'removed' ? '<span class="chip on_hold">削除</span>' : '';
    const date = (v) => U.formatDate(v) || '－';
    return `<tr><td>${esc(row ? row.wbsId : b.wbsId)}</td><td>${esc(row ? row.name : b.name)} ${mark}</td>
      <td>${date(b.startDate)}</td><td>${date(row && row.plannedStartDate)}</td><td class="num ${signClass(startDiff)}">${type === 'changed' || type === 'same' ? dayDiff(startDiff) : '－'}</td>
      <td>${date(b.endDate)}</td><td>${date(row && row.plannedEndDate)}</td><td class="num ${signClass(endDiff)}">${type === 'changed' || type === 'same' ? dayDiff(endDiff) : '－'}</td>
      <td class="num">${base ? U.formatEffort(b.estimatedEffort) : '－'}</td><td class="num">${row ? U.formatEffort(row.estimatedEffort) : '－'}</td><td class="num ${signClass(effortDiff)}">${effortDiff === undefined ? '－' : U.formatSigned(effortDiff)}</td></tr>`;
  }
  async function setBaseline() {
    const project = store.current();
    const ok = await U.confirmDialog(project.baseline
      ? { title: '基準計画の更新', danger: true, okLabel: '更新する', message: '現在の予定で基準計画を置き換えますか？', details: `<p>${U.formatDateTime(project.baseline.setAt)} に設定した基準計画は上書きされます。残しておきたい場合は、先にJSONエクスポートでバックアップしてください。</p>` }
      : { title: '基準計画の設定', okLabel: '設定する', message: '現在の開始予定日・終了予定日・想定工数を基準計画として保存しますか？' });
    if (!ok) return;
    store.commit((p) => { M.setBaseline(p); });
    U.toast('基準計画を保存しました。', 'success');
  }

  WBS.analytics = { render, setBaseline };
})(window);
