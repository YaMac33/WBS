/* ダッシュボード画面 */
(function (global) {
  'use strict';
  const WBS = global.WBS;
  const { model: M, utils: U, store, charts } = WBS;
  const { esc, icon } = U;
  const PLAN = 'var(--chart-plan)';
  const ACTUAL = 'var(--chart-actual)';

  const card = (title, body, id) => `<section class="card" ${id ? `id="${id}"` : ''}><h2>${esc(title)}</h2>${body}</section>`;
  const kpi = (label, value, unit, sub, tone) => `<div class="kpi ${tone || ''}"><span class="kpi-label">${esc(label)}</span><strong>${esc(value)}<small>${esc(unit)}</small></strong><span class="kpi-sub">${esc(sub || '')}</span></div>`;

  function memberCounts(project, leaves) {
    const rows = project.members.map((m) => ({ label: m.name, values: [leaves.filter((r) => r.assigneeId === m.id).length] }));
    const none = leaves.filter((r) => !r.assigneeId).length;
    if (none) rows.push({ label: '未割当', values: [none] });
    return rows;
  }

  function render(host) {
    const project = store.current();
    const { roots, leaves, total, day } = M.calc(project);
    const share = (n) => (total.count ? `全体の${Math.round((n / total.count) * 100)}%` : '');
    const alerts = M.alerts(project);
    const s = project.settings;
    const undated = leaves.filter((r) => !r.plannedStartDate && !r.plannedEndDate).length;
    const member = (id) => { const m = project.members.find((x) => x.id === id); return m ? m.name : '未割当'; };

    const groups = [
      ['期限超過', '終了予定日を過ぎている未完了タスク', alerts.overdue, (r) => `${U.diffDays(r.plannedEndDate, day)}日超過（${U.formatDate(r.plannedEndDate)}）`, 'danger'],
      ['期限間近', `終了予定日まで${s.dueSoonDays}日以内`, alerts.dueSoon, (r) => { const n = U.diffDays(day, r.plannedEndDate); return `${n === 0 ? '本日期限' : `あと${n}日`}（${U.formatDate(r.plannedEndDate)}）`; }, 'warn'],
      ['開始遅れ', '開始予定日を過ぎても未着手', alerts.notStarted, (r) => `${U.diffDays(r.plannedStartDate, day)}日経過（${U.formatDate(r.plannedStartDate)}）`, 'warn'],
      ['進捗停滞', `進行中で${s.stagnantDays}日以上進捗の更新なし`, alerts.stagnant, (r) => `最終更新 ${U.formatDate(r.lastUpdate)}`, 'warn'],
      ['工数超過', '実績＋残工数が想定工数を超過', alerts.overrun, (r) => `${U.formatSigned(r.effortVariance)}人日（想定 ${U.formatEffort(r.estimatedEffort)}）`, 'danger'],
    ];

    host.innerHTML = `
      <div class="page-head"><div><h1>ダッシュボード</h1><p>${esc(project.description || 'プロジェクト全体の状況')}</p></div>
        <p class="page-meta">${project.owner ? `責任者 ${esc(project.owner)}<br>` : ''}${project.plannedStartDate || project.plannedEndDate ? `期間 ${esc(U.formatDate(project.plannedStartDate) || '未定')} ～ ${esc(U.formatDate(project.plannedEndDate) || '未定')}` : ''}</p></div>
      <div class="kpis">
        ${kpi('総タスク数', total.count, '件', '子を持たない作業の数')}
        ${kpi('完了', total.done, '件', share(total.done), 'done')}
        ${kpi('進行中', total.inProgress, '件', share(total.inProgress), 'active')}
        ${kpi('未着手', total.notStarted, '件', total.onHold ? `ほかに保留 ${total.onHold}件` : share(total.notStarted), 'todo')}
        ${kpi('遅延', total.delayed, '件', '終了予定日を超過', total.delayed ? 'late' : '')}
        ${kpi('全体進捗率', U.roundProgress(total.progress), '%', `予定 ${U.formatPercent(total.plannedProgress)}`)}
        ${kpi('総想定工数', U.formatEffort(total.estimatedEffort), '人日', '')}
        ${kpi('総実績工数', U.formatEffort(total.actualEffort), '人日', `完了見込み ${U.formatEffort(total.forecastEffort)}人日`)}
      </div>
      <div class="grid-2">
        ${card('ステータス別タスク数', charts.bars({
          labelHeader: 'ステータス', series: [{ name: '件数' }], format: (v) => `${v}件`,
          rows: [['未着手', total.notStarted, 'todo'], ['進行中', total.inProgress, 'progress'], ['完了', total.done, 'done'], ['保留', total.onHold, 'hold']].map(([label, v, c]) => ({ label, values: [v], color: `var(--st-${c})` })),
        }))}
        ${card('担当者別タスク数', charts.bars({ labelHeader: '担当者', series: [{ name: '件数', color: ACTUAL }], format: (v) => `${v}件`, rows: memberCounts(project, leaves), emptyMessage: '担当者が登録されていません。' }))}
        ${card('大分類別進捗率', charts.bars({ labelHeader: '大分類', series: [{ name: '進捗率', color: ACTUAL }], format: U.formatPercent, max: 100, rows: roots.map((r) => ({ label: r.name, values: [r.progress] })), emptyMessage: 'タスクがありません。' }))}
        ${card('想定工数と実績工数（人日）', charts.bars({ labelHeader: '大分類', series: [{ name: '想定工数', color: PLAN }, { name: '実績工数', color: ACTUAL }], format: U.formatEffort, rows: roots.map((r) => ({ label: r.name, values: [r.estimatedEffort, r.actualEffort] })), emptyMessage: 'タスクがありません。' }))}
      </div>
      <section class="card"><h2>予定進捗率と実績進捗率</h2><p class="card-note">現在：予定 ${U.formatPercent(total.plannedProgress)} ／ 実績 ${U.formatPercent(total.progress)}${undated ? `（日程未設定の${undated}件は予定0%として計算）` : ''}</p><div id="dash-trend"></div></section>
      <section class="card"><h2>アラート</h2><div class="alerts">${groups.map(([title, note, list, detail, tone]) => `
        <div class="alert-group"><h3><span class="alert-mark ${list.length ? tone : 'ok'}">${icon(list.length ? 'alert' : 'check')}</span>${esc(title)}<b>${list.length}</b></h3><p>${esc(note)}</p>
          ${list.length ? `<ul>${list.map((r) => `<li><button type="button" data-task="${esc(r.id)}"><span class="alert-name"><small>${esc(r.wbsId)}</small> ${esc(r.name)}</span><span class="alert-detail">${esc(detail(r))}・${esc(member(r.assigneeId))}</span></button></li>`).join('')}</ul>` : '<p class="empty-note">該当するタスクはありません。</p>'}</div>`).join('')}</div></section>`;

    const { planned, actual } = M.progressSeries(project);
    charts.progressLines(U.$('#dash-trend', host), { day, series: [{ name: '予定', color: PLAN, dash: true, points: planned }, { name: '実績', color: ACTUAL, points: actual }] });
    U.$$('[data-task]', host).forEach((b) => b.addEventListener('click', () => WBS.wbs.editDialog(b.dataset.task)));
  }

  WBS.dashboard = { render, card, kpi, PLAN, ACTUAL };
})(window);
