/* ガントチャート画面 */
(function (global) {
  'use strict';
  const WBS = global.WBS;
  const { model: M, utils: U, store } = WBS;
  const { esc, icon, $, $$, UserError } = U;

  const SCALES = { day: { label: '日', px: 30 }, week: { label: '週', px: 11 }, month: { label: '月', px: 3.6 } };
  const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
  let scale = 'day';
  let showBaseline = false;
  let scroll = null; // {left, top}
  let projectId = null;
  let range = null; // {from, to}（日番号）
  let dragging = false;

  function computeRange(project, list, day) {
    const dates = list.flatMap((r) => [r.plannedStartDate, r.plannedEndDate]).concat(project.plannedStartDate, project.plannedEndDate);
    if (showBaseline && project.baseline) project.baseline.tasks.forEach((b) => dates.push(b.startDate, b.endDate));
    const numbers = dates.filter(Boolean).map(U.toDayNumber);
    const now = U.toDayNumber(day);
    let from = Math.min(...numbers, now);
    let to = Math.max(...numbers, now);
    // 今日から大きく離れた計画では、今日までの空白で横に伸びすぎないようにする
    if (numbers.length && Math.min(...numbers) - now > 400) from = Math.min(...numbers);
    if (numbers.length && now - Math.max(...numbers) > 400) to = Math.max(...numbers);
    return { from: from - 7, to: to + 21 };
  }

  function header(px) {
    const cells = { top: [], bottom: [] };
    const push = (row, start, end, label, cls) => cells[row].push(`<span class="${cls || ''}" style="left:${(start - range.from) * px}px;width:${(end - start + 1) * px}px">${label}</span>`);
    const eachMonth = (fn) => {
      for (let n = range.from; n <= range.to;) {
        const [y, m] = U.fromDayNumber(n).split('-').map(Number);
        const next = U.toDayNumber(m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`);
        fn(n, Math.min(range.to, next - 1), y, m);
        n = next;
      }
    };
    if (scale === 'month') {
      let yearStart = range.from;
      eachMonth((a, b, y, m) => {
        push('bottom', a, b, (b - a) * px > 24 ? `${m}月` : '');
        if (m === 12 || b === range.to) { push('top', yearStart, b, `<b>${y}年</b>`); yearStart = b + 1; }
      });
    } else {
      eachMonth((a, b, y, m) => push('top', a, b, (b - a + 1) * px > 70 ? `<b>${y}年${m}月</b>` : ''));
      for (let n = range.from; n <= range.to; n++) {
        const w = (n + 4) % 7; // 1970-01-01 は木曜日
        const d = Number(U.fromDayNumber(n).slice(8));
        if (scale === 'day') push('bottom', n, n, `${d}<i>${WEEKDAYS[w]}</i>`, w === 0 || w === 6 ? 'weekend' : '');
        else if (w === 1) push('bottom', n, Math.min(range.to, n + 6), `${U.fromDayNumber(n).slice(5).replace('-', '/')}`);
      }
    }
    return `<div>${cells.top.join('')}</div><div>${cells.bottom.join('')}</div>`;
  }

  /** 縦の罫線と土日の背景（行ごとに要素を作らず1枚の背景として描く） */
  function backdrop(px) {
    const width = (range.to - range.from + 1) * px;
    const parts = [];
    if (scale === 'month') {
      for (let n = range.from; n <= range.to; n++) if (U.fromDayNumber(n).endsWith('-01')) parts.push(`<i class="line" style="left:${(n - range.from) * px}px"></i>`);
    } else {
      for (let n = range.from; n <= range.to; n++) {
        const w = (n + 4) % 7;
        if (scale === 'day' && (w === 6 || (w === 0 && n === range.from))) parts.push(`<i class="weekend" style="left:${(n - range.from) * px}px;width:${(w === 6 ? 2 : 1) * px}px"></i>`);
        if (w === 1) parts.push(`<i class="line" style="left:${(n - range.from) * px}px"></i>`);
      }
    }
    return `<div class="gantt-backdrop" style="width:${width}px">${parts.join('')}</div>`;
  }

  function bar(row, px, base) {
    const start = row.plannedStartDate || row.plannedEndDate;
    const end = row.plannedEndDate || row.plannedStartDate;
    let html = '';
    if (base && (base.startDate || base.endDate)) {
      const a = U.toDayNumber(base.startDate || base.endDate);
      const b = U.toDayNumber(base.endDate || base.startDate);
      html += `<span class="base-bar" title="基準計画 ${U.formatDate(base.startDate)} ～ ${U.formatDate(base.endDate)}" style="left:${(a - range.from) * px}px;width:${(b - a + 1) * px}px"></span>`;
    }
    if (!start) return `${html}<span class="no-date">日程未設定</span>`;
    const left = (U.toDayNumber(start) - range.from) * px;
    const width = (U.diffDays(start, end) + 1) * px;
    const tone = row.delayed ? 'late' : row.status;
    const label = `${row.name}　${U.formatDate(row.plannedStartDate) || '未定'} ～ ${U.formatDate(row.plannedEndDate) || '未定'}　${M.STATUS[row.status]}${row.delayed ? '（遅延）' : ''} ${U.formatPercent(row.progress)}`;
    if (row.isParent) return `${html}<span class="gantt-bar summary ${tone}" title="${esc(label)}" style="left:${left}px;width:${width}px"><i style="width:${row.progress}%"></i></span>`;
    return `${html}<span class="gantt-bar ${tone}" data-bar="${esc(row.id)}" tabindex="0" role="button" title="${esc(label)}" aria-label="${esc(label)}。左右キーで1日移動、Enterで編集" style="left:${left}px;width:${width}px"><i style="width:${row.progress}%"></i><b data-edge="start"></b><b data-edge="end"></b></span><span class="bar-text" style="left:${left + width + 6}px">${row.progress > 0 ? U.formatPercent(row.progress) : ''}</span>`;
  }

  function render(host) {
    const project = store.current();
    const { list, day, rows: allRows } = M.calc(project);
    if (projectId !== project.id) { projectId = project.id; scroll = null; }
    const previous = $('.gantt', host);
    const oldFrom = range && range.from;
    range = computeRange(project, list, day);
    if (scroll && previous && oldFrom !== null) scroll.left += (oldFrom - range.from) * SCALES[scale].px; // 期間が伸びても表示位置を保つ
    const { px } = SCALES[scale];
    const rows = list.filter((r) => !r.ancestors.some((a) => store.isCollapsed(a.id)));
    const base = showBaseline && project.baseline ? new Map(project.baseline.tasks.map((b) => [b.taskId, b])) : new Map();
    const width = (range.to - range.from + 1) * px;
    const now = U.toDayNumber(day);
    const nowVisible = now >= range.from && now <= range.to;
    const memberOf = new Map(project.members.map((m) => [m.id, m.name]));

    host.innerHTML = `<div class="gantt-page">
      <div class="toolbar">
        <div class="segmented" role="group" aria-label="表示単位">${Object.entries(SCALES).map(([k, v]) => `<button type="button" data-scale="${k}" aria-pressed="${k === scale}">${v.label}</button>`).join('')}</div>
        <button type="button" class="btn" data-act="today" ${nowVisible ? '' : 'disabled'}>今日へ移動</button>
        <label class="check-label" title="${project.baseline ? '' : '基準計画が未設定です'}"><input type="checkbox" id="show-baseline" ${showBaseline && project.baseline ? 'checked' : ''} ${project.baseline ? '' : 'disabled'}>基準計画を重ねる</label>
        <span class="spacer"></span>
        <div class="legend"><span><i class="g not_started"></i>未着手</span><span><i class="g in_progress"></i>進行中</span><span><i class="g done"></i>完了</span><span><i class="g late"></i>遅延</span><span><i class="g on_hold"></i>保留</span></div>
        <button type="button" class="btn ghost" data-act="expand">すべて展開</button><button type="button" class="btn ghost" data-act="collapse">すべて折りたたむ</button>
      </div>
      ${rows.length ? `<div class="gantt" tabindex="-1"><div class="gantt-inner">
        <div class="gantt-row gantt-head"><div class="gantt-left"><span>WBS ID</span><span>タスク名</span><span>担当者</span><span>開始予定日</span><span>終了予定日</span><span>進捗率</span></div><div class="gantt-time" style="width:${width}px">${header(px)}</div></div>
        <div class="gantt-body">${backdrop(px)}${nowVisible ? `<div class="gantt-today" style="--x:${(now - range.from + 0.5) * px}px" title="今日 ${U.formatDate(day)}"></div>` : ''}
        ${rows.map((r) => `<div class="gantt-row ${r.isParent ? 'is-parent' : ''}" data-id="${esc(r.id)}"><div class="gantt-left"><span>${esc(r.wbsId)}</span><span class="gantt-name depth-${r.depth}">${r.isParent ? `<button type="button" class="toggle ${store.isCollapsed(r.id) ? '' : 'open'}" data-toggle aria-label="${store.isCollapsed(r.id) ? '展開' : '折りたたみ'}">${icon('chevron')}</button>` : ''}<button type="button" class="link" data-edit title="${esc(r.name)}">${esc(r.name)}</button></span><span>${esc(memberOf.get(r.assigneeId) || '')}</span><span>${U.formatDate(r.plannedStartDate)}</span><span class="${r.delayed ? 'late-text' : ''}">${U.formatDate(r.plannedEndDate)}</span><span>${U.formatPercent(r.progress)}</span></div><div class="gantt-time" style="width:${width}px">${bar(r, px, base.get(r.id))}</div></div>`).join('')}</div></div></div>`
    : '<div class="table-empty"><p>まだタスクがありません。</p><button type="button" class="btn primary" data-act="add">タスクを追加</button></div>'}
    </div>`;

    const wrap = $('.gantt', host);
    const toToday = () => {
      const visibleWidth = wrap.clientWidth - $('.gantt-left', wrap).offsetWidth;
      wrap.scrollLeft = (now - range.from) * px - visibleWidth / 3;
    };
    if (wrap) {
      if (scroll) { wrap.scrollLeft = scroll.left; wrap.scrollTop = scroll.top; } else if (nowVisible) toToday();
      scroll = { left: wrap.scrollLeft, top: wrap.scrollTop };
      wrap.addEventListener('scroll', () => { scroll = { left: wrap.scrollLeft, top: wrap.scrollTop }; }, { passive: true });
      bindBars(host, px);
    }

    const parents = () => list.filter((r) => r.isParent).map((r) => r.id);
    $('.gantt-page', host).addEventListener('click', (event) => {
      const t = event.target;
      const scaleButton = t.closest('[data-scale]');
      if (scaleButton) { scale = scaleButton.dataset.scale; scroll = null; render(host); return; }
      const act = t.closest('[data-act]');
      if (act) {
        ({ today: toToday, add: () => WBS.wbs.createDialog(), expand: () => store.setCollapsed(parents(), false), collapse: () => store.setCollapsed(parents(), true) })[act.dataset.act]();
        return;
      }
      const tr = t.closest('.gantt-row[data-id]');
      if (!tr) return;
      if (t.closest('[data-toggle]')) store.setCollapsed([tr.dataset.id], !store.isCollapsed(tr.dataset.id));
      else if (t.closest('[data-edit]')) WBS.wbs.editDialog(tr.dataset.id);
    });
    const check = $('#show-baseline', host);
    check.addEventListener('change', () => { showBaseline = check.checked; render(host); });
    $$('[data-bar]', host).forEach((node) => node.addEventListener('dblclick', () => allRows.has(node.dataset.bar) && WBS.wbs.editDialog(node.dataset.bar)));
  }

  /** 日程を days 日ずらす。mode: move | start | end */
  function shiftedDates(row, mode, days) {
    let start = row.plannedStartDate || row.plannedEndDate;
    let end = row.plannedEndDate || row.plannedStartDate;
    if (mode !== 'end') start = U.addDays(start, days);
    if (mode !== 'start') end = U.addDays(end, days);
    if (start > end) { if (mode === 'start') start = end; else end = start; }
    return { plannedStartDate: start, plannedEndDate: end };
  }
  function save(id, dates) {
    try { store.commit((p) => { M.setFields(p, id, dates); }); } catch (error) {
      if (!(error instanceof UserError)) throw error;
      U.toast(error.message, 'error');
    }
  }
  function bindBars(host, px) {
    const { rows } = M.calc(store.current());
    $$('[data-bar]', host).forEach((node) => {
      const row = rows.get(node.dataset.bar);
      node.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        const mode = event.target.dataset.edge || 'move';
        const startX = event.clientX;
        const wrap = $('.gantt', host);
        const startScroll = wrap.scrollLeft;
        let dates = null;
        const note = U.el('<div class="drag-note" hidden></div>');
        document.body.append(note);
        node.setPointerCapture(event.pointerId);
        dragging = true;
        const onMove = (e) => {
          const days = Math.round((e.clientX - startX + wrap.scrollLeft - startScroll) / px);
          dates = days ? shiftedDates(row, mode, days) : null;
          const shown = dates || shiftedDates(row, mode, 0);
          node.style.left = `${(U.toDayNumber(shown.plannedStartDate) - range.from) * px}px`;
          node.style.width = `${(U.diffDays(shown.plannedStartDate, shown.plannedEndDate) + 1) * px}px`;
          node.classList.add('dragging');
          note.hidden = false;
          note.textContent = `${U.formatDate(shown.plannedStartDate)} ～ ${U.formatDate(shown.plannedEndDate)}（${U.diffDays(shown.plannedStartDate, shown.plannedEndDate) + 1}日間）`;
          note.style.left = `${Math.min(e.clientX + 12, innerWidth - note.offsetWidth - 8)}px`;
          note.style.top = `${e.clientY - 40}px`;
        };
        const finish = (apply) => {
          node.removeEventListener('pointermove', onMove);
          node.removeEventListener('pointerup', onUp);
          node.removeEventListener('pointercancel', onCancel);
          document.removeEventListener('keydown', onKey, true);
          note.remove();
          dragging = false;
          if (apply && dates) save(row.id, dates);
          else if (node.classList.contains('dragging')) render(host);
        };
        const onUp = () => finish(true);
        const onCancel = () => finish(false);
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(false); } };
        node.addEventListener('pointermove', onMove);
        node.addEventListener('pointerup', onUp);
        node.addEventListener('pointercancel', onCancel);
        document.addEventListener('keydown', onKey, true);
      });
      node.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); WBS.wbs.editDialog(row.id); return; }
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        save(row.id, shiftedDates(row, event.shiftKey ? 'end' : 'move', step));
        const next = $(`[data-bar="${CSS.escape(row.id)}"]`, host);
        if (next) next.focus({ preventScroll: true });
      });
    });
  }

  WBS.gantt = { render, isDragging: () => dragging };
})(window);
