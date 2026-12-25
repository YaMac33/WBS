/* WBS一覧画面（表形式の編集・検索・並び替え・一括操作）とタスク編集ダイアログ */
(function (global) {
  'use strict';
  const WBS = global.WBS;
  const { model: M, utils: U, store } = WBS;
  const { esc, icon, $, $$, el, UserError } = U;

  /* type: 編集方法 / fixed: 非表示にできない列 */
  const COLUMNS = [
    { key: 'wbsId', label: 'WBS ID', width: 76, fixed: true },
    { key: 'category', label: '大分類', width: 110 },
    { key: 'subcategory', label: '中分類', width: 110 },
    { key: 'name', label: 'タスク', width: 250, type: 'text', fixed: true },
    { key: 'assigneeId', label: '担当者', width: 110, type: 'select' },
    { key: 'plannedStartDate', label: '開始予定日', width: 112, type: 'date' },
    { key: 'plannedEndDate', label: '終了予定日', width: 112, type: 'date' },
    { key: 'estimatedEffort', label: '想定工数', width: 84, type: 'number' },
    { key: 'actualStartDate', label: '開始日', width: 112, type: 'date' },
    { key: 'actualEndDate', label: '終了日', width: 112, type: 'date' },
    { key: 'progress', label: '進捗率', width: 118, type: 'number' },
    { key: 'status', label: 'ステータス', width: 136, type: 'select' },
    { key: 'priority', label: '優先度', width: 78, type: 'select' },
    { key: 'actualEffort', label: '実績工数', width: 84, type: 'number' },
    { key: 'remainingEffort', label: '残工数', width: 84, type: 'number' },
    { key: 'notes', label: '備考', width: 240, type: 'notes' },
  ];
  const NAME_COLUMNS = ['category', 'subcategory', 'name'];
  const EMPTY_FILTER = { q: '', category: '', subcategory: '', assignee: '', status: '', priority: '', delayed: false, startFrom: '', startTo: '', endFrom: '', endTo: '' };

  let host = null;
  let filter = { ...EMPTY_FILTER };
  let showFilters = false;
  let sort = null; // {key, dir}
  let active = null; // {id, key}
  let editing = null; // {id, key, input, cell}
  const selected = new Set();
  let lastChecked = null;
  let dragId = null;
  let scroll = { left: 0, top: 0 };
  let projectId = null;

  const visibleColumns = () => COLUMNS.filter((c) => c.fixed || !store.current().settings.hiddenColumns.includes(c.key));
  const isFiltering = () => Object.keys(EMPTY_FILTER).some((k) => filter[k] !== EMPTY_FILTER[k]);
  const memberName = (id) => { const m = store.current().members.find((x) => x.id === id); return m ? m.name : ''; };

  /* ---------- 絞り込み・並び替え ---------- */
  function matches(row) {
    const names = [...row.ancestors, row.task];
    if (filter.q) {
      const text = [row.wbsId, row.notes, ...names.map((t) => t.name)].join('\n').normalize('NFKC').toLowerCase();
      if (!filter.q.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.includes(w))) return false;
    }
    const inPath = (id) => names.some((t) => t.id === id);
    if (filter.category && !inPath(filter.category)) return false;
    if (filter.subcategory && !inPath(filter.subcategory)) return false;
    if (filter.assignee && (filter.assignee === 'none' ? !!row.assigneeId : row.assigneeId !== filter.assignee)) return false;
    if (filter.status && row.status !== filter.status) return false;
    if (filter.priority && row.priority !== filter.priority) return false;
    if (filter.delayed && !row.delayed) return false;
    const inRange = (value, from, to) => (!from && !to) || (!!value && (!from || value >= from) && (!to || value <= to));
    return inRange(row.plannedStartDate, filter.startFrom, filter.startTo) && inRange(row.plannedEndDate, filter.endFrom, filter.endTo);
  }
  function sortValue(row, key) {
    if (key === 'status') return Object.keys(M.STATUS).indexOf(row.status);
    if (key === 'priority') return Object.keys(M.PRIORITY).indexOf(row.priority);
    if (key === 'assigneeId') return memberName(row.assigneeId) || null;
    if (key === 'category') return row.ancestors[0] ? row.ancestors[0].name : null;
    if (key === 'subcategory') return row.ancestors[1] ? row.ancestors[1].name : null;
    return row[key] === '' ? null : row[key];
  }
  /** 表示する行を返す。並び替え中は階層を解除し、末端タスクだけの一覧にする。 */
  function visible() {
    const { list, leaves } = M.calc(store.current());
    const matched = isFiltering() ? leaves.filter(matches) : leaves;
    if (sort) {
      const rows = matched.map((r, i) => ({ r, i, v: sort.key === 'wbsId' ? i : sortValue(r, sort.key) }));
      rows.sort((a, b) => {
        if (a.v === null || b.v === null) return a.v === b.v ? a.i - b.i : a.v === null ? 1 : -1; // 空欄は常に末尾
        const c = typeof a.v === 'string' ? a.v.localeCompare(b.v, 'ja', { numeric: true }) : a.v - b.v;
        return c * sort.dir || a.i - b.i;
      });
      return { rows: rows.map((x) => x.r), matched };
    }
    if (isFiltering()) {
      const keep = new Set();
      matched.forEach((r) => { keep.add(r.id); r.ancestors.forEach((a) => keep.add(a.id)); });
      return { rows: list.filter((r) => keep.has(r.id)), matched };
    }
    return { rows: list.filter((r) => !r.ancestors.some((a) => store.isCollapsed(a.id))), matched };
  }

  /* ---------- 表示 ---------- */
  function display(row, key) {
    switch (key) {
      case 'assigneeId': return row.assigneeId ? esc(memberName(row.assigneeId)) : '';
      case 'plannedStartDate': case 'plannedEndDate': case 'actualStartDate': case 'actualEndDate': return U.formatDate(row[key]);
      case 'estimatedEffort': case 'actualEffort': case 'remainingEffort': return U.formatEffort(row[key]);
      case 'progress': return progressBar(row);
      case 'status': return statusChip(row);
      case 'priority': return `<span class="priority ${row.priority}">${M.PRIORITY[row.priority]}</span>`;
      case 'notes': return `<span class="note-text">${esc(row.notes)}</span>`;
      default: return esc(row[key]);
    }
  }
  const progressBar = (row) => `<span class="progress"><span><i class="${row.delayed ? 'late' : row.status}" style="width:${row.progress}%"></i></span><b>${U.formatPercent(row.progress)}</b></span>`;
  const statusChip = (row) => `<span class="chip ${row.status}">${M.STATUS[row.status]}</span>${row.delayed ? '<span class="chip late">遅延</span>' : ''}`;

  function nameCell(row, key, span, flat) {
    const toggle = !flat && row.isParent
      ? `<button type="button" class="toggle ${store.isCollapsed(row.id) && !isFiltering() ? '' : 'open'}" data-toggle aria-label="${store.isCollapsed(row.id) ? '展開' : '折りたたみ'}" ${isFiltering() ? 'disabled' : ''}>${icon('chevron')}</button>`
      : '';
    return `<td class="name-cell depth-${row.depth} ${row.isParent ? 'parent' : ''}" data-key="name" colspan="${span}" tabindex="-1"><div>${toggle}<span class="name-text" title="${esc(row.name)}">${esc(row.name)}</span><span class="row-actions">${!flat && row.depth < M.MAX_DEPTH ? `<button type="button" data-add-child title="子タスクを追加" aria-label="子タスクを追加">${icon('plus')}</button>` : ''}<button type="button" data-menu title="操作メニュー" aria-label="「${esc(row.name)}」の操作メニュー">${icon('more')}</button></span></div></td>`;
  }
  function rowView(row, columns) {
    const flat = !!sort;
    const nameColumns = columns.filter((c) => NAME_COLUMNS.includes(c.key)).map((c) => c.key);
    // 大分類は「大分類」列、中分類は「中分類」列から始め、「タスク」列までを結合する
    const target = flat ? 'name' : nameColumns.find((k) => NAME_COLUMNS.indexOf(k) >= row.depth - 1);
    const cells = columns.flatMap((c) => {
      const index = nameColumns.indexOf(c.key);
      if (index >= 0) {
        const at = nameColumns.indexOf(target);
        if (index < at) return `<td class="ancestor">${flat ? esc(row.ancestors[NAME_COLUMNS.indexOf(c.key)] ? row.ancestors[NAME_COLUMNS.indexOf(c.key)].name : '') : ''}</td>`;
        return index === at ? nameCell(row, c.key, nameColumns.length - at, flat) : [];
      }
      if (c.key === 'wbsId') return `<td class="id-cell">${esc(row.wbsId)}</td>`;
      const locked = row.isParent && M.ROLLUP_FIELDS.includes(c.key);
      return `<td data-key="${c.key}" class="${c.type === 'number' ? 'num' : ''} ${locked ? 'locked' : ''} ${c.key === 'plannedEndDate' && row.delayed ? 'late-text' : ''}" ${locked ? 'title="子タスクから自動集計"' : ''} tabindex="-1">${display(row, c.key)}</td>`;
    });
    return {
      id: row.id,
      className: `depth-${row.depth} ${row.isParent ? 'is-parent' : ''} ${selected.has(row.id) ? 'selected' : ''}`,
      cells: [
        `<td class="check-cell"><input type="checkbox" data-check aria-label="「${esc(row.name)}」を選択" ${selected.has(row.id) ? 'checked' : ''}></td>`,
        `<td class="grip-cell">${flat || isFiltering() ? '' : `<span class="grip" draggable="true" title="ドラッグして移動">${icon('grip')}</span>`}</td>`,
        ...cells,
      ],
    };
  }
  /** 変化したセルだけを差し替える。編集確定と同時に別のセルをクリックしても、クリック先の要素が消えないようにするため。 */
  function patchBody(tbody, rows) {
    const existing = new Map(Array.from(tbody.rows, (tr) => [tr.dataset.id, tr]));
    rows.forEach((row, i) => {
      let tr = existing.get(row.id);
      if (!tr || tr.cellHtml.length !== row.cells.length) {
        const fresh = el(`<table><tbody><tr data-id="${esc(row.id)}">${row.cells.join('')}</tr></tbody></table>`).rows[0];
        if (tr) tr.replaceWith(fresh);
        tr = fresh;
      } else {
        row.cells.forEach((html, n) => { if (tr.cellHtml[n] !== html) tr.cells[n].replaceWith(el(html)); });
      }
      tr.cellHtml = row.cells;
      if (tr.className !== row.className) tr.className = row.className;
      existing.delete(row.id);
      if (tbody.rows[i] !== tr) tbody.insertBefore(tr, tbody.rows[i] || null);
    });
    existing.forEach((tr) => tr.remove());
  }
  /** 内容が変わったときだけ書き換える */
  function setHtml(node, html) {
    if (node.currentHtml === html) return;
    node.innerHTML = html;
    node.currentHtml = html;
  }

  function mount(container) {
    host = container;
    host.innerHTML = `
      <div class="wbs-page">
        <div class="toolbar">
          <button type="button" class="btn primary" data-act="add">${icon('plus')}タスク追加</button>
          <button type="button" class="btn" data-act="add-root">${icon('plus')}大分類</button>
          <label class="search">${icon('search')}<input type="search" id="wbs-search" placeholder="タスク名・分類・備考を検索" aria-label="検索"></label>
          <button type="button" class="btn" data-act="filters" aria-expanded="false">${icon('filter')}フィルタ<b class="badge" id="filter-count" hidden></b></button>
          <label class="check-label"><input type="checkbox" id="wbs-delayed">遅延のみ</label>
          <span class="spacer"></span>
          <button type="button" class="btn ghost" data-act="expand">すべて展開</button>
          <button type="button" class="btn ghost" data-act="collapse">すべて折りたたむ</button>
          <button type="button" class="btn ghost" data-act="columns">${icon('columns')}列</button>
        </div>
        <div class="filter-panel" hidden>
          <label>大分類<select data-filter="category"></select></label>
          <label>中分類<select data-filter="subcategory"></select></label>
          <label>担当者<select data-filter="assignee"></select></label>
          <label>ステータス<select data-filter="status"><option value="">すべて</option>${options(M.STATUS)}</select></label>
          <label>優先度<select data-filter="priority"><option value="">すべて</option>${options(M.PRIORITY)}</select></label>
          <fieldset><legend>開始予定日</legend><input type="date" data-filter="startFrom" aria-label="開始予定日（から）"> ～ <input type="date" data-filter="startTo" aria-label="開始予定日（まで）"></fieldset>
          <fieldset><legend>終了予定日</legend><input type="date" data-filter="endFrom" aria-label="終了予定日（から）"> ～ <input type="date" data-filter="endTo" aria-label="終了予定日（まで）"></fieldset>
          <button type="button" class="btn ghost" data-act="clear">条件をクリア</button>
        </div>
        <div class="selection-bar" hidden></div>
        <div class="sort-note" hidden></div>
        <div class="table-wrap"><table class="wbs-table"><colgroup></colgroup><thead></thead><tbody></tbody></table><div class="table-empty" hidden></div></div>
        <div class="table-summary"></div>
      </div>`;
    host.addEventListener('click', onClick);
    host.addEventListener('dblclick', (event) => { const td = event.target.closest('td[data-key]'); if (td && !event.target.closest('button')) startEdit(td.parentNode.dataset.id, td.dataset.key); });
    host.addEventListener('keydown', onKeydown);
    host.addEventListener('input', onFilterInput);
    host.addEventListener('change', onChange);
    const wrap = $('.table-wrap', host);
    wrap.addEventListener('scroll', () => { scroll = { left: wrap.scrollLeft, top: wrap.scrollTop }; }, { passive: true });
    bindDrag($('tbody', host));
    $('#wbs-search', host).value = filter.q;
    $('#wbs-delayed', host).checked = filter.delayed;
    $$('[data-filter]', host).forEach((i) => { i.value = filter[i.dataset.filter]; });
  }
  function options(map, value) { return Object.entries(map).map(([k, v]) => `<option value="${esc(k)}" ${k === value ? 'selected' : ''}>${esc(v)}</option>`).join(''); }

  function render(container) {
    const project = store.current();
    if (projectId !== project.id) {
      projectId = project.id;
      filter = { ...EMPTY_FILTER };
      sort = active = lastChecked = null;
      selected.clear();
      scroll = { left: 0, top: 0 };
      if (host && host.isConnected) host.replaceChildren();
    }
    if (!container.querySelector('.wbs-page')) {
      const fresh = el('<div class="view-root"></div>');
      container.replaceChildren(fresh);
      mount(fresh);
    }
    refresh();
  }
  function refresh() {
    editing = null;
    const project = store.current();
    const { rows: all } = M.calc(project);
    [...selected].forEach((id) => { if (!all.has(id)) selected.delete(id); });
    ['category', 'subcategory'].forEach((k) => { if (filter[k] && !all.has(filter[k])) filter[k] = ''; });
    if (filter.assignee && filter.assignee !== 'none' && !memberName(filter.assignee)) filter.assignee = '';
    const hadFocus = $('tbody', host).contains(document.activeElement);

    refreshFilters();
    const columns = visibleColumns();
    const { rows, matched } = visible();
    const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.id));
    // 左端の列を固定表示するための位置
    const table = $('.wbs-table', host);
    const narrow = innerWidth <= 640; // スマートフォンでは分類列を字下げ程度の幅にし、名称を画面内に収める
    const widths = [34, 26, ...columns.map((c) => (narrow && ['category', 'subcategory'].includes(c.key) ? 26 : narrow && c.key === 'wbsId' ? 58 : narrow && c.key === 'name' ? 198 : c.width))];
    table.style.width = `${widths.reduce((a, b) => a + b, 0)}px`;
    setHtml($('colgroup', table), widths.map((w) => `<col style="width:${w}px">`).join(''));
    setHtml($('thead', table), `<tr><th class="check-cell"><input type="checkbox" data-check-all aria-label="表示中のすべてを選択"></th><th class="grip-cell"></th>${columns.map((c) => {
      const dir = sort && sort.key === c.key ? sort.dir : 0;
      return `<th class="${c.key === 'wbsId' ? 'id-cell' : ''} ${c.type === 'number' ? 'num' : ''}" aria-sort="${dir === 1 ? 'ascending' : dir === -1 ? 'descending' : 'none'}"><button type="button" data-sort="${c.key}" title="クリックで並び替え">${esc(c.label)}<span>${dir === 1 ? '▲' : dir === -1 ? '▼' : ''}</span></button></th>`;
    }).join('')}</tr>`);
    $('[data-check-all]', table).checked = allChecked;
    patchBody($('tbody', table), rows.map((r) => rowView(r, columns)));

    const emptyNode = $('.table-empty', host);
    emptyNode.hidden = rows.length > 0;
    if (!rows.length) emptyNode.innerHTML = project.tasks.length
      ? '<p>条件に一致するタスクがありません。</p><button type="button" class="btn" data-act="clear">条件をクリア</button>'
      : '<p>まだタスクがありません。</p><button type="button" class="btn primary" data-act="add">タスクを追加</button> <button type="button" class="btn" data-act="paste">Excelの表を取り込む</button>';

    const sortNote = $('.sort-note', host);
    sortNote.hidden = !sort;
    if (sort) sortNote.innerHTML = `「${esc(COLUMNS.find((c) => c.key === sort.key).label)}」の${sort.dir > 0 ? '昇順' : '降順'}で表示中（階層表示と行の移動は一時的に解除）<button type="button" class="btn small" data-act="unsort">元の並びに戻す</button>`;

    const s = M.summarize(matched);
    $('.table-summary', host).innerHTML = `<span>${matched.length === M.calc(project).leaves.length ? `全${matched.length}タスク` : `${M.calc(project).leaves.length}タスク中 ${matched.length}件`}</span><span>想定 <b>${U.formatEffort(s.estimatedEffort)}</b>人日</span><span>実績 <b>${U.formatEffort(s.actualEffort)}</b>人日</span><span>残 <b>${U.formatEffort(s.remainingEffort)}</b>人日</span><span>進捗率 <b>${U.formatPercent(s.progress)}</b></span>`;
    refreshSelection();
    const wrap = $('.table-wrap', host);
    wrap.scrollLeft = scroll.left;
    wrap.scrollTop = scroll.top;
    markActive(hadFocus);
  }
  function refreshFilters() {
    const { roots, list } = M.calc(store.current());
    const set = (key, items) => {
      const node = $(`[data-filter="${key}"]`, host);
      setHtml(node, `<option value="">すべて</option>${items.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}`);
      node.value = filter[key];
    };
    set('category', roots.map((r) => [r.id, `${r.wbsId} ${r.name}`]));
    set('subcategory', list.filter((r) => r.depth === 2 && (!filter.category || r.parentId === filter.category)).map((r) => [r.id, `${r.wbsId} ${r.name}`]));
    set('assignee', [['none', '未割当'], ...store.current().members.map((m) => [m.id, m.name])]);
    const count = ['category', 'subcategory', 'assignee', 'status', 'priority', 'startFrom', 'startTo', 'endFrom', 'endTo'].filter((k) => filter[k]).length;
    const badge = $('#filter-count', host);
    badge.hidden = !count;
    badge.textContent = count;
    $('.filter-panel', host).hidden = !showFilters;
    $('[data-act="filters"]', host).setAttribute('aria-expanded', showFilters);
  }
  function refreshSelection() {
    const bar = $('.selection-bar', host);
    bar.hidden = !selected.size;
    if (!selected.size) return;
    setHtml(bar, `<b>${selected.size}行を選択中</b>
      <select data-bulk="assigneeId" aria-label="担当者を一括変更"><option value="" selected>担当者を変更…</option><option value="none">未割当にする</option>${options(Object.fromEntries(store.current().members.map((m) => [m.id, m.name])))}</select>
      <select data-bulk="status" aria-label="ステータスを一括変更"><option value="" selected>ステータスを変更…</option>${options(M.STATUS)}</select>
      <button type="button" class="btn small danger" data-act="bulk-delete">${icon('trash')}削除</button>
      <button type="button" class="btn small ghost" data-act="unselect">選択解除</button>`);
    $$('select', bar).forEach((node) => { node.value = ''; });
  }

  /* ---------- セルの選択と編集 ---------- */
  const rowNode = (id) => $(`tbody tr[data-id="${CSS.escape(id)}"]`, host);
  const cellNode = (id, key) => { const tr = rowNode(id); return tr && $(`td[data-key="${key}"]`, tr); };
  function markActive(focus) {
    $$('td.active', host).forEach((td) => { td.classList.remove('active'); td.tabIndex = -1; });
    const td = active && cellNode(active.id, active.key);
    if (!td) return;
    td.classList.add('active');
    td.tabIndex = 0;
    if (focus) {
      td.focus({ preventScroll: true });
      reveal(td);
    }
  }
  /** 固定列・見出しに隠れない位置までスクロールする */
  function reveal(td) {
    const wrap = $('.table-wrap', host);
    const w = wrap.getBoundingClientRect();
    const c = td.getBoundingClientRect();
    const sticky = $('thead .id-cell', host).getBoundingClientRect().right - w.left;
    const head = $('thead', host).offsetHeight;
    if (c.left < w.left + sticky) wrap.scrollLeft -= w.left + sticky - c.left;
    else if (c.right > w.left + wrap.clientWidth) wrap.scrollLeft += Math.min(c.right - w.left - wrap.clientWidth, c.left - w.left - sticky);
    if (c.top < w.top + head) wrap.scrollTop -= w.top + head - c.top;
    else if (c.bottom > w.top + wrap.clientHeight) wrap.scrollTop += c.bottom - w.top - wrap.clientHeight;
  }
  function setActive(id, key) { active = { id, key }; markActive(true); }
  function moveActive(dx, dy) {
    if (!active) return;
    const ids = $$('tbody tr', host).map((tr) => tr.dataset.id);
    const keys = visibleColumns().filter((c) => c.type).map((c) => c.key);
    let r = ids.indexOf(active.id);
    let k = keys.indexOf(active.key);
    if (r < 0) return;
    k += dx;
    if (k < 0) { k = r > 0 ? keys.length - 1 : 0; r--; } else if (k >= keys.length) { k = r < ids.length - 1 ? 0 : keys.length - 1; r++; }
    r = Math.min(ids.length - 1, Math.max(0, r + dy));
    setActive(ids[r], keys[k]);
  }

  function startEdit(id, key, typed) {
    if (editing) return;
    const row = M.calc(store.current()).rows.get(id);
    const column = COLUMNS.find((c) => c.key === key);
    if (!row || !column || !column.type) return;
    if (row.isParent && M.ROLLUP_FIELDS.includes(key)) { U.toast('子タスクから自動集計される項目のため、直接編集できません。'); return; }
    setActive(id, key);
    const cell = cellNode(id, key);
    const value = row.task[key];
    let input;
    if (column.type === 'select') {
      const map = key === 'status' ? M.STATUS : key === 'priority' ? M.PRIORITY : null;
      input = el(`<select>${map ? options(map, value) : `<option value="">未割当</option>${store.current().members.map((m) => `<option value="${esc(m.id)}" ${m.id === value ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}`}</select>`);
    } else if (column.type === 'notes') {
      input = el('<textarea rows="3"></textarea>');
      input.value = value;
    } else {
      input = el(`<input type="${column.type === 'date' ? 'date' : 'text'}" ${column.type === 'number' ? 'inputmode="decimal"' : ''} ${column.type === 'date' ? 'max="2999-12-31"' : ''}>`);
      input.value = value ?? '';
    }
    input.setAttribute('aria-label', column.label);
    const textual = column.type === 'text' || column.type === 'number' || column.type === 'notes';
    if (typed && textual) input.value = '';
    cell.classList.add('editing');
    cell.replaceChildren(input);
    cell.parentNode.cellHtml[cell.cellIndex] = null; // 編集後に必ず描き直す
    editing = { id, key, input };
    input.focus();
    if (!typed && textual && input.select) input.select();
    if (column.type === 'select' && input.showPicker) { try { input.showPicker(); } catch (e) { /* ユーザー操作外では開けない */ } }
    input.addEventListener('blur', () => { if (editing && editing.input === input) finishEdit({ revertOnError: true }); });
    if (column.type === 'select') input.addEventListener('change', () => { if (editing && editing.input === input) finishEdit({ focus: true }); });
  }
  /** 編集を確定する。確定できたら true */
  function finishEdit({ revertOnError, focus } = {}) {
    if (!editing) return true;
    const { id, key, input } = editing;
    try {
      if (input.validity && input.validity.badInput) throw new UserError('日付が最後まで入力されていません。');
      const value = input.value;
      const current = M.findTask(store.current(), id)[key];
      editing = null;
      if (String(current ?? '') === value) refresh();
      else applyChange((p) => M.setField(p, id, key, value));
      if (focus) markActive(true);
      return true;
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      U.toast(error.message, 'error');
      if (revertOnError) { editing = null; refresh(); } else { editing = { id, key, input }; input.focus(); }
      return false;
    }
  }
  function cancelEdit() { editing = null; refresh(); markActive(true); }
  /** 変更を確定し、連動した変更があれば知らせる */
  function applyChange(fn) {
    const note = store.commit(fn);
    if (typeof note === 'string' && note) U.toast(note);
  }
  /** 利用者起因のエラーは通知して続行する */
  function attempt(fn) {
    try { return fn(); } catch (error) {
      if (!(error instanceof UserError)) throw error;
      U.toast(error.message, 'error');
      return undefined;
    }
  }

  /* ---------- イベント ---------- */
  function onKeydown(event) {
    if (event.isComposing || event.keyCode === 229) {
      // 日本語入力の開始: 選択中のセルをその場で編集状態にして変換を受け取る
      if (!editing && active && event.target.matches && event.target.matches('td[data-key]')) startEdit(active.id, active.key, true);
      return;
    }
    if (editing) {
      if (event.key === 'Escape') { event.preventDefault(); cancelEdit(); return; }
      if (event.key === 'Enter' && editing.input.tagName === 'TEXTAREA' && (event.altKey || event.shiftKey)) {
        if (event.altKey) { event.preventDefault(); editing.input.setRangeText('\n', editing.input.selectionStart, editing.input.selectionEnd, 'end'); }
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const back = event.shiftKey ? -1 : 1;
        if (finishEdit()) { if (event.key === 'Tab') moveActive(back, 0); else moveActive(0, back); }
      }
      return;
    }
    if (!active || !event.target.matches('td[data-key]')) return;
    const id = active.id;
    const arrows = { ArrowUp: [0, -1, 'up'], ArrowDown: [0, 1, 'down'], ArrowLeft: [-1, 0, 'outdent'], ArrowRight: [1, 0, 'indent'] }[event.key];
    if (arrows) {
      event.preventDefault();
      const horizontal = arrows[0] !== 0;
      if (event.altKey && event.shiftKey === horizontal) shift(id, arrows[2]);
      else if (!event.altKey) moveActive(arrows[0], arrows[1]);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Enter' || event.key === 'F2') { event.preventDefault(); startEdit(id, active.key); } else if (event.key === 'Tab') {
      event.preventDefault();
      moveActive(event.shiftKey ? -1 : 1, 0);
    } else if (event.key === 'Escape') { event.target.blur(); active = null; markActive(); } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (!['name', 'status', 'priority'].includes(active.key)) attempt(() => applyChange((p) => M.setField(p, id, active.key, '')));
    } else if (event.key.length === 1) startEdit(id, active.key, true);
  }

  function onClick(event) {
    const target = event.target;
    const act = target.closest('[data-act]');
    if (act) return actions[act.dataset.act](act);
    const sorter = target.closest('[data-sort]');
    if (sorter) {
      const key = sorter.dataset.sort;
      if (!sort || sort.key !== key) sort = { key, dir: 1 };
      else if (sort.dir === 1) sort.dir = -1;
      else sort = null;
      return refresh();
    }
    const tr = target.closest('tbody tr');
    if (!tr) return undefined;
    const id = tr.dataset.id;
    if (target.closest('[data-check]')) return toggleSelection(id, target.checked, event.shiftKey);
    if (target.closest('[data-toggle]')) return store.setCollapsed([id], !store.isCollapsed(id));
    if (target.closest('[data-add-child]')) return quickAdd({ parentId: id });
    const menu = target.closest('[data-menu]');
    if (menu) return rowMenu(menu, id);
    const td = target.closest('td[data-key]');
    if (!td || (editing && td.contains(editing.input))) return undefined;
    if (active && active.id === id && active.key === td.dataset.key) startEdit(id, td.dataset.key);
    else setActive(id, td.dataset.key);
    return undefined;
  }
  function onFilterInput(event) {
    if (event.target.id === 'wbs-search') filter.q = event.target.value.trim();
    else if (event.target.id === 'wbs-delayed') filter.delayed = event.target.checked;
    else if (event.target.dataset.filter) {
      filter[event.target.dataset.filter] = event.target.value;
      if (event.target.dataset.filter === 'category') filter.subcategory = '';
    } else return;
    refresh();
  }
  function onChange(event) {
    if (event.target.matches('[data-check-all]')) {
      const { rows } = visible();
      rows.forEach((r) => (event.target.checked ? selected.add(r.id) : selected.delete(r.id)));
      if (event.target.checked && !isFiltering() && !sort) M.calc(store.current()).list.forEach((r) => selected.add(r.id));
      refresh();
    } else if (event.target.dataset.bulk && event.target.value) bulkChange(event.target.dataset.bulk, event.target.value);
  }

  /* ---------- 選択と一括操作 ---------- */
  function toggleSelection(id, checked, range) {
    const { rows, matched } = visible();
    const ids = rows.map((r) => r.id);
    let targets = [id];
    if (range && lastChecked && ids.includes(lastChecked)) {
      const [a, b] = [ids.indexOf(lastChecked), ids.indexOf(id)].sort((x, y) => x - y);
      targets = ids.slice(a, b + 1);
    }
    const shown = new Set([...ids, ...matched.map((r) => r.id)]);
    const { rows: all, list } = M.calc(store.current());
    targets.forEach((t) => {
      const under = all.get(t).isParent ? list.filter((r) => r.ancestors.some((a) => a.id === t) && (!isFiltering() || shown.has(r.id))).map((r) => r.id) : [];
      [t, ...under].forEach((x) => (checked ? selected.add(x) : selected.delete(x)));
    });
    // 配下の一部を外したら、親の選択も外す（意図しない配下ごとの削除を防ぐ）
    if (!checked) targets.forEach((t) => all.get(t).ancestors.forEach((a) => selected.delete(a.id)));
    lastChecked = id;
    refresh();
  }
  function bulkChange(field, value) {
    const { rows } = M.calc(store.current());
    const ids = [...selected].filter((id) => !rows.get(id).isParent);
    if (!ids.length) { U.toast('変更できるタスク（子を持たない行）が選択されていません。', 'error'); return refresh(); }
    attempt(() => store.commit((p) => { ids.forEach((id) => M.setField(p, id, field, value === 'none' ? null : value)); }));
    refresh();
    U.toast(`${ids.length}件の${field === 'status' ? 'ステータス' : '担当者'}を変更しました。`, 'success');
    return undefined;
  }
  async function confirmDelete(ids) {
    const { rows, list } = M.calc(store.current());
    const set = new Set(ids);
    const affected = list.filter((r) => set.has(r.id) || r.ancestors.some((a) => set.has(a.id)));
    const hidden = affected.length - ids.length;
    const ok = await U.confirmDialog({
      title: 'タスクの削除', danger: true, okLabel: '削除する',
      message: ids.length === 1 ? `「${rows.get(ids[0]).name}」を削除しますか？` : `選択した${ids.length}行を削除しますか？`,
      details: hidden ? `<p>選択していない配下のタスク${hidden}件も含め、合計${affected.length}件が削除されます。</p>` : '',
    });
    if (!ok) return;
    store.commit((p) => { M.deleteTasks(p, ids); });
    U.toast(`${affected.length}件を削除しました。「元に戻す」で復元できます。`, 'success');
  }

  /* ---------- 行の操作 ---------- */
  function shift(id, direction) {
    if (sort || isFiltering()) return U.toast('並び替え・絞り込みを解除してから移動してください。', 'error');
    attempt(() => {
      const moved = store.commit((p) => M.shiftTask(p, id, direction));
      if (moved === false) U.toast('これ以上移動できません。');
      else {
        const parentId = M.findTask(store.current(), id).parentId;
        if (parentId && store.isCollapsed(parentId)) store.setCollapsed([parentId], false);
        if (active) markActive(true);
      }
    });
    return undefined;
  }
  function noteFirstChild(parentId) {
    const parent = parentId && M.calc(store.current()).rows.get(parentId);
    if (parent && !parent.isParent && (parent.estimatedEffort || parent.progress || parent.plannedStartDate || parent.plannedEndDate)) {
      return `「${parent.name}」の日程・工数・進捗は、今後は子タスクからの集計で表示します。`;
    }
    return '';
  }
  /** 行を追加し、そのまま名称を入力できる状態にする */
  function quickAdd({ parentId = null, afterId = null }) {
    if (isFiltering() || sort) resetView();
    const note = noteFirstChild(parentId);
    const task = attempt(() => store.commit((p) => M.insertTask(p, { name: '新しいタスク' }, { parentId, afterId })));
    if (!task) return;
    if (parentId && store.isCollapsed(parentId)) store.setCollapsed([parentId], false);
    if (note) U.toast(note);
    startEdit(task.id, 'name');
  }
  function resetView() {
    filter = { ...EMPTY_FILTER };
    sort = null;
    $('#wbs-search', host).value = '';
    $('#wbs-delayed', host).checked = false;
    $$('[data-filter]', host).forEach((i) => { i.value = ''; });
    refresh();
  }
  function duplicate(id) {
    const copy = store.commit((p) => M.duplicateTask(p, id));
    U.toast('複製しました（実績と進捗はリセットしています）。', 'success');
    if (host && host.isConnected && rowNode(copy.id)) setActive(copy.id, 'name');
  }
  function rowMenu(anchor, id) {
    const row = M.calc(store.current()).rows.get(id);
    const fixed = !!sort || isFiltering();
    U.openMenu(anchor, [
      { icon: 'edit', label: '詳細を編集', run: () => editDialog(id) },
      { icon: 'plus', label: `下に${M.LEVEL_NAMES[row.depth - 1]}を追加`, run: () => quickAdd({ parentId: row.parentId, afterId: id }) },
      { icon: 'plus', label: '子タスクを追加', disabled: row.depth >= M.MAX_DEPTH, run: () => quickAdd({ parentId: id }) },
      { icon: 'copy', label: '複製', run: () => duplicate(id) },
      '-',
      { label: '上へ移動', hint: 'Alt+↑', disabled: fixed, run: () => shift(id, 'up') },
      { label: '下へ移動', hint: 'Alt+↓', disabled: fixed, run: () => shift(id, 'down') },
      { label: '階層を下げる', hint: 'Alt+Shift+→', disabled: fixed, run: () => shift(id, 'indent') },
      { label: '階層を上げる', hint: 'Alt+Shift+←', disabled: fixed, run: () => shift(id, 'outdent') },
      '-',
      { icon: 'trash', label: '削除', danger: true, run: () => confirmDelete([id]) },
    ]);
  }

  function bindDrag(tbody) {
    let drop = null;
    const clear = () => { $$('.drop-before,.drop-after,.drop-child', tbody).forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-child')); drop = null; };
    tbody.addEventListener('dragstart', (event) => {
      const grip = event.target.closest && event.target.closest('.grip');
      if (!grip) return event.preventDefault();
      const tr = grip.closest('tr');
      dragId = tr.dataset.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', dragId);
      event.dataTransfer.setDragImage(tr, 40, 16);
      tr.classList.add('dragging');
      return undefined;
    });
    tbody.addEventListener('dragover', (event) => {
      const tr = event.target.closest('tr');
      if (!dragId || !tr) return;
      const targetId = tr.dataset.id;
      const project = store.current();
      const { rows } = M.calc(project);
      const row = rows.get(targetId);
      const invalid = targetId === dragId || row.ancestors.some((a) => a.id === dragId);
      clear();
      if (invalid) return;
      const rect = tr.getBoundingClientRect();
      const ratio = (event.clientY - rect.top) / rect.height;
      const height = M.heightOf(project, dragId);
      const canChild = row.depth + height <= M.MAX_DEPTH;
      const canSibling = row.depth - 1 + height <= M.MAX_DEPTH;
      let position = ratio < 0.3 ? 'before' : ratio > 0.7 ? 'after' : 'child';
      if (position === 'child' && !canChild) position = ratio < 0.5 ? 'before' : 'after';
      const openParent = row.isParent && !store.isCollapsed(targetId);
      if (position !== 'child' && !canSibling) return;
      if (position === 'after' && openParent) { if (!canChild) return; position = 'child-first'; }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      tr.classList.add(position === 'before' ? 'drop-before' : position === 'child' ? 'drop-child' : 'drop-after');
      const first = position === 'child-first' ? row.children.find((c) => c.id !== dragId) : null;
      drop = position === 'child-first' ? (first ? { id: first.id, position: 'before' } : null) : { id: targetId, position };
    });
    tbody.addEventListener('drop', (event) => {
      event.preventDefault();
      const target = drop;
      const id = dragId;
      dragId = null;
      clear();
      if (!target || !id) return;
      attempt(() => {
        store.commit((p) => { M.moveTask(p, id, target.id, target.position); });
        if (target.position === 'child' && store.isCollapsed(target.id)) store.setCollapsed([target.id], false);
      });
    });
    tbody.addEventListener('dragend', () => { dragId = null; clear(); $$('.dragging', tbody).forEach((n) => n.classList.remove('dragging')); });
  }

  /* ---------- ツールバー ---------- */
  const parentIds = () => M.calc(store.current()).list.filter((r) => r.isParent).map((r) => r.id);
  const actions = {
    add: () => createDialog(),
    'add-root': () => quickAdd({}),
    paste: () => WBS.io.importTable(),
    filters: () => { showFilters = !showFilters; refreshFilters(); },
    clear: resetView,
    unsort: () => { sort = null; refresh(); },
    expand: () => store.setCollapsed(parentIds(), false),
    collapse: () => store.setCollapsed(parentIds(), true),
    'bulk-delete': () => confirmDelete([...selected]),
    unselect: () => { selected.clear(); refresh(); },
    columns: async () => {
      const hidden = store.current().settings.hiddenColumns;
      const result = await U.openDialog({
        title: '表示する列', size: 'small',
        body: `<div class="column-list">${COLUMNS.map((c) => `<label class="check-label"><input type="checkbox" value="${c.key}" ${c.fixed || !hidden.includes(c.key) ? 'checked' : ''} ${c.fixed ? 'disabled' : ''}>${esc(c.label)}</label>`).join('')}</div>`,
        actions: [{ id: 'cancel', label: 'キャンセル', cancel: true }, { id: 'ok', label: '適用', kind: 'primary', validate: (dlg) => ({ hidden: $$('input:not(:checked)', dlg).map((i) => i.value) }) }],
      });
      if (result) store.commit((p) => { p.settings.hiddenColumns = result.value.hidden; });
    },
  };

  /* ---------- 追加・編集ダイアログ ---------- */
  function taskForm(row, parentId) {
    const project = store.current();
    const { list } = M.calc(project);
    const v = row || M.createTask({ name: '' });
    const locked = !!(row && row.isParent);
    const height = row ? M.heightOf(project, row.id) : 1;
    const parents = list.filter((r) => r.depth + height <= M.MAX_DEPTH && (!row || (r.id !== row.id && !r.ancestors.some((a) => a.id === row.id))));
    const input = (name, label, type, extra) => `<label>${label}<input name="${name}" type="${type}" value="${esc(v[name] ?? '')}" ${extra || ''} ${locked && M.ROLLUP_FIELDS.includes(name) ? 'disabled' : ''}></label>`;
    const date = (name, label) => input(name, label, 'date', 'max="2999-12-31"');
    const effort = (name, label) => input(name, label, 'number', 'min="0" step="any" inputmode="decimal"');
    const remaining = `<label>残工数（人日）<input name="remainingEffort" type="number" min="0" step="any" inputmode="decimal" value="${locked || v.remainingManual ? esc(v.remainingEffort) : ''}" placeholder="自動計算${row ? `（${U.formatEffort(v.remainingEffort)}）` : ''}" ${locked ? 'disabled' : ''}></label>`;
    return `${locked ? '<p class="info">子タスクがあるため、日程・工数・進捗率・ステータスは子タスクから自動集計されます。</p>' : ''}
      <div class="form-grid">
        <label class="wide">名称<input name="name" type="text" value="${esc(v.name)}" required maxlength="300" autofocus></label>
        <label class="wide">上位の分類<select name="parentId"><option value="">なし（大分類として登録）</option>${parents.map((r) => `<option value="${esc(r.id)}" ${r.id === parentId ? 'selected' : ''}>${'　'.repeat(r.depth - 1)}${esc(r.wbsId)} ${esc(r.name)}</option>`).join('')}</select></label>
        <label>担当者<select name="assigneeId"><option value="">未割当</option>${options(Object.fromEntries(project.members.map((m) => [m.id, m.name])), v.assigneeId)}</select></label>
        <label>優先度<select name="priority">${options(M.PRIORITY, v.priority)}</select></label>
        ${date('plannedStartDate', '開始予定日')}${date('plannedEndDate', '終了予定日')}
        ${date('actualStartDate', '開始日（実績）')}${date('actualEndDate', '終了日（実績）')}
        <label>ステータス<select name="status" ${locked ? 'disabled' : ''}>${options(M.STATUS, v.status)}</select></label>
        <label>進捗率（%）<input name="progress" type="number" min="0" max="100" step="any" value="${locked ? U.roundProgress(v.progress) : esc(v.progress)}" ${locked ? 'disabled' : ''}></label>
        ${effort('estimatedEffort', '想定工数（人日）')}${effort('actualEffort', '実績工数（人日）')}${remaining}
        <label class="wide">備考<textarea name="notes" rows="3">${esc(v.notes)}</textarea></label>
      </div>`;
  }
  function readForm(dlg) {
    const bad = $$('input', dlg).find((i) => i.validity.badInput);
    if (bad) { bad.focus(); throw new UserError('入力途中または正しくない値があります。日付と数値を確認してください。'); }
    const values = Object.fromEntries(new FormData($('form', dlg)));
    values.assigneeId = values.assigneeId || null;
    values.parentId = values.parentId || null;
    if (!values.name.trim()) throw new UserError('名称を入力してください。');
    return values;
  }
  async function createDialog() {
    const { rows } = M.calc(store.current());
    const base = active && rows.get(active.id);
    const parentId = base ? (base.depth < M.MAX_DEPTH ? base.id : base.parentId) : null;
    let note = '';
    const result = await U.openDialog({
      title: 'タスク追加', body: taskForm(null, parentId),
      actions: [{ id: 'cancel', label: 'キャンセル', cancel: true }, { id: 'ok', label: '追加', kind: 'primary', validate: (dlg) => {
        const { parentId: parent, ...values } = readForm(dlg);
        note = noteFirstChild(parent);
        return store.commit((p) => {
          const task = M.insertTask(p, { name: values.name.trim() }, { parentId: parent });
          M.setFields(p, task.id, values);
          return task;
        });
      } }],
    });
    if (!result) return;
    if (note) U.toast(note);
    const task = result.value;
    if (task.parentId) store.setCollapsed(M.calc(store.current()).rows.get(task.id).ancestors.map((a) => a.id), false);
    if (!host || !host.isConnected) return;
    if (rowNode(task.id)) setActive(task.id, 'name');
    else U.toast('追加しました。現在の絞り込み条件では表示されません。');
  }
  async function editDialog(id) {
    const row = M.calc(store.current()).rows.get(id);
    if (!row) return;
    await U.openDialog({
      title: `${row.wbsId} の編集`, body: taskForm(row, row.parentId),
      actions: [{ id: 'cancel', label: 'キャンセル', cancel: true }, { id: 'ok', label: '保存', kind: 'primary', validate: (dlg) => {
        const { parentId, ...values } = readForm(dlg);
        store.commit((p) => {
          M.setFields(p, id, values);
          const task = M.findTask(p, id);
          if (parentId !== task.parentId) {
            if (parentId) M.moveTask(p, id, parentId, 'child');
            else { p.tasks = p.tasks.filter((t) => t !== task); task.parentId = null; p.tasks.push(task); }
          }
        });
        return true;
      } }],
    });
  }

  function showAssignee(id) {
    filter = { ...EMPTY_FILTER, assignee: id };
    showFilters = true;
    projectId = store.current().id;
    location.hash = '#wbs';
  }

  WBS.wbs = { render, editDialog, createDialog, statusChip, progressBar, showAssignee, isEditing: () => !!editing, commitEdit: () => finishEdit({ revertOnError: true }) };
})(window);
