/* データモデル（DOM・保存処理に依存しない純粋なロジック）
 * - 構造: project { members[], tasks[], progressHistory[], baseline, settings }
 * - tasks は「表示順（親→子）」に並んだフラットな配列。親子関係は parentId で表す。
 * - 子を持つタスクの日付・工数・進捗・ステータスは calc() が子から集計し、保存値は変更しない。
 */
(function (global) {
  'use strict';
  const WBS = (global.WBS = global.WBS || {});
  const U = WBS.utils;
  const { UserError } = U;

  const APP_NAME = 'WBS Manager';
  const SCHEMA_VERSION = 1;
  const MAX_DEPTH = 3;
  const LEVEL_NAMES = ['大分類', '中分類', 'タスク'];
  const STATUS = { not_started: '未着手', in_progress: '進行中', done: '完了', on_hold: '保留' };
  const PRIORITY = { high: '高', medium: '中', low: '低' };
  const DEFAULT_SETTINGS = { dueSoonDays: 7, stagnantDays: 7, hiddenColumns: [] };
  const DATE_LABELS = {
    plannedStartDate: '開始予定日', plannedEndDate: '終了予定日', actualStartDate: '開始日', actualEndDate: '終了日',
  };
  const EFFORT_LABELS = { estimatedEffort: '想定工数', actualEffort: '実績工数', remainingEffort: '残工数' };
  const ROLLUP_FIELDS = ['plannedStartDate', 'plannedEndDate', 'actualStartDate', 'actualEndDate',
    'estimatedEffort', 'actualEffort', 'remainingEffort', 'progress', 'status'];
  const MAX_EFFORT = 1000000;

  const now = () => new Date().toISOString();

  /* ---------- 生成 ---------- */
  function createTask(values) {
    const at = now();
    return Object.assign({
      id: U.uid('task'), wbsId: '', parentId: null, name: '新しいタスク', assigneeId: null,
      plannedStartDate: null, plannedEndDate: null, actualStartDate: null, actualEndDate: null,
      estimatedEffort: 0, actualEffort: 0, remainingEffort: 0, remainingManual: false,
      progress: 0, status: 'not_started', priority: 'medium', notes: '', createdAt: at, updatedAt: at,
    }, values);
  }
  function createProject(values) {
    const at = now();
    return Object.assign({
      id: U.uid('project'), name: '新しいプロジェクト', description: '', plannedStartDate: null, plannedEndDate: null,
      owner: '', createdAt: at, updatedAt: at, members: [], tasks: [], progressHistory: [], baseline: null,
      settings: { ...DEFAULT_SETTINGS, hiddenColumns: [] },
    }, values);
  }
  const createMember = (values) => Object.assign({ id: U.uid('member'), name: '', department: '', notes: '' }, values);

  /* ---------- 階層 ---------- */
  function childrenMap(project) {
    const map = new Map([[null, []]]);
    project.tasks.forEach((t) => map.set(t.id, []));
    project.tasks.forEach((t) => map.get(t.parentId).push(t));
    return map;
  }
  /** 配列を親→子の順に並べ直し、WBS ID を採番し直す（内部IDは変わらない） */
  function normalize(project) {
    const children = childrenMap(project);
    const ordered = [];
    const walk = (parentId, prefix) => children.get(parentId).forEach((task, i) => {
      task.wbsId = prefix ? `${prefix}.${i + 1}` : String(i + 1);
      ordered.push(task);
      walk(task.id, task.wbsId);
    });
    walk(null, '');
    project.tasks = ordered;
    return project;
  }
  const findTask = (project, id) => project.tasks.find((t) => t.id === id);
  function descendants(project, id) {
    const children = childrenMap(project);
    const result = [];
    const walk = (pid) => children.get(pid).forEach((t) => { result.push(t); walk(t.id); });
    walk(id);
    return result;
  }
  function depthOf(project, task) {
    let depth = 1;
    let current = task;
    while (current.parentId) { current = findTask(project, current.parentId); depth++; }
    return depth;
  }
  function heightOf(project, id) {
    const children = childrenMap(project);
    const h = (pid) => children.get(pid).reduce((max, t) => Math.max(max, 1 + h(t.id)), 0);
    return 1 + h(id);
  }

  /* ---------- 集計 ---------- */
  const calcCache = new WeakMap();
  const invalidate = (project) => calcCache.delete(project);

  const min = (list) => list.reduce((a, b) => (b && (!a || b < a) ? b : a), null);
  const max = (list) => list.reduce((a, b) => (b && (!a || b > a) ? b : a), null);
  const sum = (list, key) => list.reduce((total, x) => total + x[key], 0);

  /** 想定工数による加重平均。想定工数がすべて0なら単純平均。 */
  function weighted(items, key) {
    if (!items.length) return 0;
    const total = sum(items, 'estimatedEffort');
    if (total > 0) return items.reduce((acc, x) => acc + x[key] * x.estimatedEffort, 0) / total;
    return sum(items, key) / items.length;
  }
  function rollupStatus(items) {
    if (items.every((x) => x.status === 'done')) return 'done';
    if (items.every((x) => x.status === 'not_started')) return 'not_started';
    if (items.some((x) => x.status === 'on_hold') && items.every((x) => x.status === 'on_hold' || x.status === 'done')) return 'on_hold';
    return 'in_progress';
  }
  /** 指定日時点の予定進捗率（予定期間の暦日で按分。日程未設定は0%） */
  function plannedProgressAt(task, date) {
    const start = task.plannedStartDate || task.plannedEndDate;
    const end = task.plannedEndDate || task.plannedStartDate;
    if (!start || date < start) return 0;
    if (date >= end) return 100;
    return ((U.diffDays(start, date) + 1) / (U.diffDays(start, end) + 1)) * 100;
  }

  /** 全タスクの表示用の値を計算する。結果: { rows: Map(id→row), list, roots, leaves, total } */
  function calc(project, date) {
    const day = date || U.today();
    const cached = calcCache.get(project);
    if (cached && cached.day === day) return cached;
    const children = childrenMap(project);
    const rows = new Map();
    const build = (task, depth, ancestors) => {
      const kids = children.get(task.id).map((c) => build(c, depth + 1, [...ancestors, task]));
      const row = { ...task, task, depth, ancestors, children: kids, isParent: kids.length > 0 };
      if (row.isParent) {
        row.plannedStartDate = min(kids.map((k) => k.plannedStartDate));
        row.plannedEndDate = max(kids.map((k) => k.plannedEndDate));
        row.actualStartDate = min(kids.map((k) => k.actualStartDate));
        row.status = rollupStatus(kids);
        row.actualEndDate = row.status === 'done' ? max(kids.map((k) => k.actualEndDate)) : null;
        ['estimatedEffort', 'actualEffort', 'remainingEffort'].forEach((f) => { row[f] = U.round1(sum(kids, f)); });
        row.progress = weighted(kids, 'progress');
        row.plannedProgress = weighted(kids, 'plannedProgress');
      } else {
        row.plannedProgress = plannedProgressAt(task, day);
      }
      row.forecastEffort = U.round1(row.actualEffort + row.remainingEffort);
      row.effortVariance = U.round1(row.forecastEffort - row.estimatedEffort);
      row.delayed = row.status !== 'done' && !!row.plannedEndDate && row.plannedEndDate < day;
      rows.set(task.id, row);
      return row;
    };
    const roots = children.get(null).map((t) => build(t, 1, []));
    const list = project.tasks.map((t) => rows.get(t.id));
    const leaves = list.filter((r) => !r.isParent);
    const result = { day, rows, list, roots, leaves, total: { ...summarize(leaves), progress: weighted(roots, 'progress'), plannedProgress: weighted(roots, 'plannedProgress') } };
    calcCache.set(project, result);
    return result;
  }
  /** 末端タスクの一覧を件数・工数・進捗に集計する */
  function summarize(leaves) {
    const count = (s) => leaves.filter((r) => r.status === s).length;
    const estimatedEffort = U.round1(sum(leaves, 'estimatedEffort'));
    const actualEffort = U.round1(sum(leaves, 'actualEffort'));
    const remainingEffort = U.round1(sum(leaves, 'remainingEffort'));
    return {
      count: leaves.length, done: count('done'), inProgress: count('in_progress'), notStarted: count('not_started'),
      onHold: count('on_hold'), delayed: leaves.filter((r) => r.delayed).length,
      estimatedEffort, actualEffort, remainingEffort,
      forecastEffort: U.round1(actualEffort + remainingEffort),
      effortVariance: U.round1(actualEffort + remainingEffort - estimatedEffort),
      progress: weighted(leaves, 'progress'), plannedProgress: weighted(leaves, 'plannedProgress'),
    };
  }
  function alerts(project) {
    const { leaves, day } = calc(project);
    const s = project.settings;
    const last = new Map();
    project.progressHistory.forEach((h) => { if (!last.has(h.taskId) || h.at > last.get(h.taskId)) last.set(h.taskId, h.at); });
    const lastUpdate = (r) => {
      const at = last.get(r.id);
      return at ? U.localDate(new Date(at)) : r.actualStartDate || r.plannedStartDate;
    };
    return {
      overdue: leaves.filter((r) => r.delayed),
      dueSoon: leaves.filter((r) => r.status !== 'done' && r.plannedEndDate && r.plannedEndDate >= day && U.diffDays(day, r.plannedEndDate) <= s.dueSoonDays),
      notStarted: leaves.filter((r) => r.status === 'not_started' && r.plannedStartDate && r.plannedStartDate < day),
      stagnant: leaves.filter((r) => r.status === 'in_progress' && lastUpdate(r) && U.diffDays(lastUpdate(r), day) >= s.stagnantDays)
        .map((r) => ({ ...r, lastUpdate: lastUpdate(r) })),
      overrun: leaves.filter((r) => r.effortVariance > 0),
    };
  }

  /** 進捗履歴から日別の進捗率を復元する（重みは現在の想定工数）。 */
  function progressSeries(project, rootId) {
    const { rows, roots, day, leaves } = calc(project);
    const scope = rootId ? [rows.get(rootId)] : roots;
    const inScope = leaves.filter((r) => !rootId || r.id === rootId || r.ancestors.some((a) => a.id === rootId));
    if (!inScope.length) return { planned: [], actual: [] };
    const history = new Map(inScope.map((r) => [r.id, []]));
    project.progressHistory.forEach((h) => { if (history.has(h.taskId)) history.get(h.taskId).push({ ...h, day: U.localDate(new Date(h.at)) }); });
    history.forEach((list) => list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)));
    const valueAt = (row, date) => {
      const list = history.get(row.id);
      let value = list.length ? list[0].before : row.progress;
      for (const h of list) { if (h.day > date) break; value = h.after; }
      return value;
    };
    const aggregate = (nodes, date, leafValue) => {
      const items = nodes.map((n) => ({
        estimatedEffort: n.estimatedEffort, v: n.isParent ? aggregate(n.children, date, leafValue) : leafValue(n, date),
      }));
      return weighted(items, 'v');
    };
    const changes = [].concat(...history.values()).map((h) => h.day);
    const planStart = min(inScope.map((r) => r.plannedStartDate || r.plannedEndDate));
    const planEnd = max(inScope.map((r) => r.plannedEndDate || r.plannedStartDate));
    const first = min([planStart, min(changes)]) || day;
    const planned = [];
    if (planStart) {
      const from = U.toDayNumber(planStart) - 1;
      const to = U.toDayNumber(planEnd);
      const step = Math.max(1, Math.ceil((to - from) / 180));
      for (let n = from; ; n = Math.min(to, n + step)) {
        const date = U.fromDayNumber(n);
        planned.push({ date, value: aggregate(scope, date, plannedProgressAt) });
        if (n >= to) break;
      }
    }
    const points = new Set(changes);
    if (first <= day) points.add(first);
    points.add(day);
    changes.forEach((d) => { const prev = U.addDays(d, -1); if (prev >= first) points.add(prev); });
    const actual = [...points].filter((d) => d <= day).sort().map((date) => ({ date, value: aggregate(scope, date, valueAt) }));
    return { planned, actual };
  }

  /* ---------- 編集 ---------- */
  function autoRemaining(task) {
    if (!task.remainingManual) task.remainingEffort = U.round1(task.estimatedEffort * (1 - task.progress / 100));
  }
  function recordProgress(project, task, before) {
    if (before === task.progress) return;
    project.progressHistory.push({ id: U.uid('history'), taskId: task.id, taskName: task.name, at: now(), before, after: task.progress });
  }
  function markDone(task, day) {
    task.progress = 100;
    task.status = 'done';
    task.remainingEffort = 0;
    task.remainingManual = false;
    if (!task.actualEndDate) task.actualEndDate = task.actualStartDate && task.actualStartDate > day ? task.actualStartDate : day;
    if (!task.actualStartDate) task.actualStartDate = task.plannedStartDate && task.plannedStartDate <= task.actualEndDate ? task.plannedStartDate : task.actualEndDate;
  }
  function parseEffort(value, label) {
    if (value === '' || value === null || value === undefined) return 0;
    const n = typeof value === 'number' ? value : Number(toHalfWidth(value));
    if (!Number.isFinite(n) || n < 0 || n > MAX_EFFORT) throw new UserError(`${label}は0以上の数値で入力してください。`);
    return U.round1(n);
  }
  const toHalfWidth = (v) => String(v).trim().replace(/[０-９．％／－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/,/g, '');

  /** 1項目を更新する。関連項目（ステータス⇔進捗⇔実績日⇔残工数）も整合させる。戻り値は利用者への補足。 */
  function setField(project, id, field, rawValue) {
    const task = findTask(project, id);
    if (!task) throw new UserError('対象のタスクが見つかりません。');
    if (ROLLUP_FIELDS.includes(field) && project.tasks.some((t) => t.parentId === id)) {
      throw new UserError('子タスクから自動集計される項目のため、直接編集できません。');
    }
    const day = U.today();
    const before = task.progress;
    let note = '';
    switch (field) {
      case 'name': {
        const name = String(rawValue ?? '').trim();
        if (!name) throw new UserError('名称を入力してください。');
        task.name = name;
        break;
      }
      case 'notes': task.notes = String(rawValue ?? ''); break;
      case 'assigneeId':
        if (rawValue && !project.members.some((m) => m.id === rawValue)) throw new UserError('担当者が見つかりません。');
        task.assigneeId = rawValue || null;
        break;
      case 'priority':
        if (!PRIORITY[rawValue]) throw new UserError('優先度の値が正しくありません。');
        task.priority = rawValue;
        break;
      case 'plannedStartDate': case 'plannedEndDate': case 'actualStartDate': case 'actualEndDate': {
        const value = rawValue || null;
        if (value && !U.isIsoDate(value)) throw new UserError(`${DATE_LABELS[field]}の日付が正しくありません。`);
        if (field === 'plannedStartDate' && value && task.plannedEndDate && value > task.plannedEndDate) {
          const span = task.plannedStartDate ? U.diffDays(task.plannedStartDate, task.plannedEndDate) : 0;
          task.plannedEndDate = U.addDays(value, span);
          note = `期間を保つため、終了予定日を ${U.formatDate(task.plannedEndDate)} に変更しました。`;
        }
        if (field === 'plannedEndDate' && value && task.plannedStartDate && value < task.plannedStartDate) throw new UserError('終了予定日は開始予定日以降にしてください。');
        if (field === 'actualStartDate' && value && task.actualEndDate && value > task.actualEndDate) throw new UserError('開始日は終了日以前にしてください。');
        if (field === 'actualEndDate' && value && task.actualStartDate && value < task.actualStartDate) throw new UserError('終了日は開始日以降にしてください。');
        task[field] = value;
        if (field === 'actualStartDate' && value && task.status === 'not_started') { task.status = 'in_progress'; note = 'ステータスを「進行中」にしました。'; }
        if (field === 'actualEndDate' && value && task.status !== 'done') { markDone(task, day); note = 'ステータスを「完了」、進捗率を100%にしました。'; }
        break;
      }
      case 'estimatedEffort': task.estimatedEffort = parseEffort(rawValue, EFFORT_LABELS[field]); autoRemaining(task); break;
      case 'actualEffort': task.actualEffort = parseEffort(rawValue, EFFORT_LABELS[field]); break;
      case 'remainingEffort':
        // 空欄にすると「想定工数 ×（1 − 進捗率）」の自動計算に戻る
        task.remainingManual = !(rawValue === '' || rawValue === null || rawValue === undefined);
        if (task.remainingManual) task.remainingEffort = parseEffort(rawValue, EFFORT_LABELS[field]);
        else autoRemaining(task);
        break;
      case 'progress': {
        const n = rawValue === '' || rawValue === null ? 0 : Number(toHalfWidth(rawValue).replace('%', ''));
        if (!Number.isFinite(n) || n < 0 || n > 100) throw new UserError('進捗率は0～100の数値で入力してください。');
        const value = Math.round(n);
        const wasDone = task.status === 'done';
        if (value === 100) markDone(task, day);
        else {
          task.progress = value;
          if (wasDone) { task.actualEndDate = null; task.status = value === 0 ? 'not_started' : 'in_progress'; }
          if (value > 0 && task.status === 'not_started') task.status = 'in_progress';
          if (value > 0 && !task.actualStartDate) task.actualStartDate = day;
          autoRemaining(task);
        }
        break;
      }
      case 'status': {
        if (!STATUS[rawValue]) throw new UserError('ステータスの値が正しくありません。');
        if (rawValue === task.status) break;
        const wasDone = task.status === 'done';
        if (rawValue === 'done') { markDone(task, day); break; }
        task.status = rawValue;
        if (wasDone) {
          // 完了を取り消したときは、完了直前の進捗率に戻す
          const last = project.progressHistory.filter((h) => h.taskId === id && h.after === 100).pop();
          task.progress = last ? last.before : 0;
          task.actualEndDate = null;
        }
        if (rawValue === 'not_started') { task.progress = 0; task.actualStartDate = null; task.actualEndDate = null; }
        if (rawValue === 'in_progress' && !task.actualStartDate) task.actualStartDate = day;
        autoRemaining(task);
        break;
      }
      default: throw new Error(`unknown field: ${field}`);
    }
    recordProgress(project, task, before);
    task.updatedAt = now();
    return note;
  }

  /** 編集フォームの内容をまとめて反映する（依存関係の少ない順に適用） */
  function setFields(project, id, values) {
    const task = findTask(project, id);
    const isParent = project.tasks.some((t) => t.parentId === id);
    const v = {};
    Object.keys(values).forEach((k) => { if (!isParent || !ROLLUP_FIELDS.includes(k)) v[k] = values[k]; });
    const check = (a, b, message) => { if (v[a] && v[b] && v[a] > v[b]) throw new UserError(message); };
    check('plannedStartDate', 'plannedEndDate', '終了予定日は開始予定日以降にしてください。');
    check('actualStartDate', 'actualEndDate', '終了日は開始日以降にしてください。');
    const original = { ...task };
    const changed = (f) => f in v && String(v[f] ?? '') !== String(original[f] ?? '');
    // 開始→終了の順で個別に検証されないよう、期間はまとめて更新する
    [['plannedStartDate', 'plannedEndDate'], ['actualStartDate', 'actualEndDate']].forEach(([s, e]) => {
      if (!changed(s) && !changed(e)) return;
      [s, e].forEach((f) => { if (v[f] && !U.isIsoDate(v[f])) throw new UserError(`${DATE_LABELS[f]}の日付が正しくありません。`); });
      if (s === 'plannedStartDate') { task[s] = v[s] || null; task[e] = v[e] || null; }
    });
    ['name', 'assigneeId', 'priority', 'notes', 'estimatedEffort', 'actualEffort', 'progress', 'status'].forEach((f) => {
      if (changed(f)) setField(project, id, f, v[f]);
    });
    if (changed('actualStartDate') || changed('actualEndDate')) {
      // 実績日は、ステータス変更で自動設定された値よりも利用者の入力を優先する
      const reopened = original.status === 'done' && task.status !== 'done';
      const end = reopened && !changed('actualEndDate') ? null : v.actualEndDate;
      task.actualStartDate = null;
      task.actualEndDate = null;
      if (v.actualStartDate) setField(project, id, 'actualStartDate', v.actualStartDate);
      if (end) setField(project, id, 'actualEndDate', end);
      else if (task.status === 'done' && original.status !== 'done') markDone(task, U.today());
    }
    if (changed('remainingEffort') && task.status !== 'done') setField(project, id, 'remainingEffort', v.remainingEffort);
    task.updatedAt = now();
  }

  /** 追加位置: afterId があればその兄弟の直後、なければ parentId の末尾 */
  function insertTask(project, values, { parentId = null, afterId = null } = {}) {
    if (parentId && depthOf(project, findTask(project, parentId)) >= MAX_DEPTH) throw new UserError(`階層は${MAX_DEPTH}階層までです。`);
    const task = createTask({ ...values, parentId });
    let index = project.tasks.length;
    if (afterId) index = project.tasks.findIndex((t) => t.id === afterId) + 1;
    project.tasks.splice(index, 0, task);
    normalize(project);
    return task;
  }
  function deleteTasks(project, ids) {
    const remove = new Set(ids);
    project.tasks.forEach((t) => { if (remove.has(t.parentId)) remove.add(t.id); }); // tasks は親→子の順
    project.tasks = project.tasks.filter((t) => !remove.has(t.id));
    normalize(project);
    return remove.size;
  }
  /** 配下ごと複製する。計画値は引き継ぎ、実績・進捗はリセットする。 */
  function duplicateTask(project, id) {
    const source = [findTask(project, id), ...descendants(project, id)];
    const ids = new Map(source.map((t) => [t.id, U.uid('task')]));
    const at = now();
    const copies = source.map((t, i) => ({
      ...t, id: ids.get(t.id), parentId: i === 0 ? t.parentId : ids.get(t.parentId), name: i === 0 ? `${t.name}（コピー）` : t.name,
      progress: 0, status: 'not_started', actualStartDate: null, actualEndDate: null, actualEffort: 0,
      remainingEffort: t.estimatedEffort, remainingManual: false, createdAt: at, updatedAt: at,
    }));
    const lastIndex = project.tasks.indexOf(source[source.length - 1]);
    project.tasks.splice(lastIndex + 1, 0, ...copies);
    normalize(project);
    return copies[0];
  }
  /** position: 'before' | 'after' | 'child' */
  function moveTask(project, id, targetId, position) {
    if (id === targetId) return false;
    const task = findTask(project, id);
    const target = findTask(project, targetId);
    const own = new Set([id, ...descendants(project, id).map((t) => t.id)]);
    if (own.has(targetId)) throw new UserError('自分自身の配下には移動できません。');
    const parentId = position === 'child' ? targetId : target.parentId;
    const parentDepth = parentId ? depthOf(project, findTask(project, parentId)) : 0;
    if (parentDepth + heightOf(project, id) > MAX_DEPTH) throw new UserError(`階層は${MAX_DEPTH}階層までのため、ここには移動できません。`);
    project.tasks = project.tasks.filter((t) => t !== task);
    task.parentId = parentId;
    const index = project.tasks.indexOf(target);
    if (position === 'child') project.tasks.push(task);
    else project.tasks.splice(position === 'before' ? index : index + 1, 0, task);
    normalize(project);
    return true;
  }
  /** direction: 'up' | 'down' | 'indent' | 'outdent'。移動できない場合は false */
  function shiftTask(project, id, direction) {
    const task = findTask(project, id);
    const siblings = project.tasks.filter((t) => t.parentId === task.parentId);
    const i = siblings.indexOf(task);
    if (direction === 'up') return i > 0 && moveTask(project, id, siblings[i - 1].id, 'before');
    if (direction === 'down') return i < siblings.length - 1 && moveTask(project, id, siblings[i + 1].id, 'after');
    if (direction === 'indent') return i > 0 && moveTask(project, id, siblings[i - 1].id, 'child');
    return !!task.parentId && moveTask(project, id, task.parentId, 'after');
  }

  /* ---------- 基準計画 ---------- */
  function setBaseline(project) {
    const { list } = calc(project);
    project.baseline = {
      setAt: now(),
      tasks: list.map((r) => ({
        taskId: r.id, wbsId: r.wbsId, name: r.name, isParent: r.isParent,
        startDate: r.plannedStartDate, endDate: r.plannedEndDate, estimatedEffort: r.estimatedEffort,
      })),
    };
  }
  function compareBaseline(project) {
    if (!project.baseline) return null;
    const { rows, list } = calc(project);
    const base = new Map(project.baseline.tasks.map((b) => [b.taskId, b]));
    const diff = (a, b) => (a && b ? U.diffDays(a, b) : null);
    const items = list.map((r) => {
      const b = base.get(r.id);
      if (!b) return { type: 'added', row: r };
      const item = {
        row: r, base: b, startDiff: diff(b.startDate, r.plannedStartDate), endDiff: diff(b.endDate, r.plannedEndDate),
        effortDiff: U.round1(r.estimatedEffort - b.estimatedEffort),
      };
      const same = b.startDate === r.plannedStartDate && b.endDate === r.plannedEndDate && item.effortDiff === 0;
      item.type = same ? 'same' : 'changed';
      return item;
    });
    project.baseline.tasks.forEach((b) => { if (!rows.has(b.taskId)) items.push({ type: 'removed', base: b }); });
    return items;
  }

  /* ---------- 複製・入出力 ---------- */
  const clone = (value) => JSON.parse(JSON.stringify(value));
  function duplicateProject(project) {
    const at = now();
    return { ...clone(project), id: U.uid('project'), name: `${project.name}（コピー）`, createdAt: at, updatedAt: at };
  }
  function buildExport(projects) {
    return {
      appName: APP_NAME, schemaVersion: SCHEMA_VERSION, exportedAt: now(),
      projects: projects.map((p) => {
        const { rows } = calc(p);
        const copy = clone(p);
        // 親タスクの集計値は参考情報。インポート時は子タスクから再計算する。
        copy.tasks.forEach((t) => {
          const r = rows.get(t.id);
          if (!r.isParent) return;
          t.rollup = {};
          ROLLUP_FIELDS.forEach((f) => { t.rollup[f] = f === 'progress' ? U.round1(r[f]) : r[f]; });
        });
        return copy;
      }),
    };
  }
  function exportFileName(name, date) {
    const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+|[. ]+$/g, '').slice(0, 80) || 'プロジェクト';
    return `WBS_${safe}_${(date || U.today()).replace(/-/g, '')}.json`;
  }

  /** 旧バージョンの JSON を1つ新しい形式に変換する関数を {旧バージョン: fn(data)} で登録する */
  const MIGRATIONS = {};

  /** JSON文字列を検証し {data, errors, warnings} を返す。errors が空のときだけ data を利用できる。 */
  function parseImport(text) {
    const errors = [];
    const warnings = [];
    const fail = (message) => { errors.push(message); return { data: null, errors, warnings }; };
    let raw;
    try { raw = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return fail(`JSONとして読み取れません（${e.message}）。`); }
    if (!isObject(raw)) return fail('JSONの最上位がオブジェクトではありません。');
    if (raw.appName !== APP_NAME) return fail(`${APP_NAME} のデータではありません（appName が一致しません）。`);
    if (!Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 1) return fail('データ形式バージョン（schemaVersion）がないか、正しくありません。');
    if (raw.schemaVersion > SCHEMA_VERSION) return fail(`新しいバージョンのデータ（schemaVersion ${raw.schemaVersion}）です。このアプリは ${SCHEMA_VERSION} まで対応しています。`);
    for (let v = raw.schemaVersion; v < SCHEMA_VERSION; v++) {
      if (!MIGRATIONS[v]) return fail(`schemaVersion ${v} からの変換に対応していません。`);
      raw = MIGRATIONS[v](raw);
    }
    if (!Array.isArray(raw.projects) || !raw.projects.length) return fail('プロジェクト情報（projects）がありません。');
    const projects = raw.projects.map((p, i) => readProject(p, `プロジェクト${i + 1}`, errors, warnings));
    const ids = projects.filter(Boolean).map((p) => p.id);
    if (new Set(ids).size !== ids.length) errors.push('プロジェクトIDが重複しています。');
    if (errors.length) return { data: null, errors, warnings };
    return { data: { exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : null, projects }, errors, warnings };
  }
  const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

  /** 入力オブジェクトを信用せず、既知の項目だけを型検証しながら読み取る */
  function reader(source, where, errors) {
    const bad = (key, expected) => { errors.push(`${where}: ${key} は${expected}にしてください。`); };
    const missing = (key) => source[key] === undefined || source[key] === null;
    return {
      id(key) {
        if (typeof source[key] === 'string' && source[key]) return source[key];
        bad(key, '空でない文字列（必須）');
        return null;
      },
      required(key) {
        if (typeof source[key] === 'string' && source[key].trim()) return source[key];
        bad(key, '空でない文字列（必須）');
        return '';
      },
      text(key) {
        if (missing(key)) return '';
        if (typeof source[key] === 'string') return source[key];
        bad(key, '文字列');
        return '';
      },
      ref(key) {
        if (missing(key)) return null;
        if (typeof source[key] === 'string' && source[key]) return source[key];
        bad(key, '文字列またはnull');
        return null;
      },
      date(key) {
        if (missing(key) || source[key] === '') return null;
        if (U.isIsoDate(source[key])) return source[key];
        bad(key, '実在する日付（YYYY-MM-DD）');
        return null;
      },
      time(key, fallback) {
        if (missing(key)) return fallback;
        if (typeof source[key] === 'string' && !Number.isNaN(Date.parse(source[key]))) return source[key];
        bad(key, '日時');
        return fallback;
      },
      number(key, fallback, maxValue) {
        if (missing(key)) return fallback;
        if (typeof source[key] === 'number' && Number.isFinite(source[key]) && source[key] >= 0 && source[key] <= maxValue) return source[key];
        bad(key, `0～${maxValue}の数値`);
        return fallback;
      },
      choice(key, options, fallback) {
        if (missing(key)) return fallback;
        if (typeof source[key] === 'string' && Object.prototype.hasOwnProperty.call(options, source[key])) return source[key];
        bad(key, `${Object.keys(options).join(' / ')} のいずれか`);
        return fallback;
      },
      list(key) {
        if (missing(key)) return [];
        if (Array.isArray(source[key])) return source[key];
        bad(key, '配列');
        return [];
      },
    };
  }

  function readProject(source, label, errors, warnings) {
    if (!isObject(source)) { errors.push(`${label}: オブジェクトではありません。`); return null; }
    const where = typeof source.name === 'string' && source.name ? `「${source.name}」` : label;
    const r = reader(source, where, errors);
    const at = now();
    const project = createProject({
      id: r.id('id'), name: r.required('name'), description: r.text('description'), owner: r.text('owner'),
      plannedStartDate: r.date('plannedStartDate'), plannedEndDate: r.date('plannedEndDate'),
      createdAt: r.time('createdAt', at), updatedAt: r.time('updatedAt', at),
    });
    if (project.plannedStartDate && project.plannedEndDate && project.plannedStartDate > project.plannedEndDate) errors.push(`${where}: 終了予定日が開始予定日より前です。`);
    if (!Array.isArray(source.tasks)) errors.push(`${where}: タスク情報（tasks）がありません。`);
    const each = (key, itemLabel, fn) => r.list(key).map((item, i) => {
      const itemWhere = `${where} ${itemLabel}${i + 1}`;
      if (!isObject(item)) { errors.push(`${itemWhere}: オブジェクトではありません。`); return null; }
      return fn(reader(item, itemWhere, errors), item, itemWhere);
    }).filter(Boolean);
    const unique = (list, itemLabel) => {
      const seen = new Set();
      list.forEach((x) => { if (x.id && seen.has(x.id)) errors.push(`${where}: ${itemLabel}ID「${x.id}」が重複しています。`); seen.add(x.id); });
      return seen;
    };

    project.members = each('members', '担当者', (m) => createMember({ id: m.id('id'), name: m.required('name'), department: m.text('department'), notes: m.text('notes') }));
    const memberIds = unique(project.members, '担当者');

    project.tasks = Array.isArray(source.tasks) ? each('tasks', 'タスク', (t, item, itemWhere) => {
      const task = createTask({
        id: t.id('id'), wbsId: t.text('wbsId'), parentId: t.ref('parentId'), name: t.required('name'), assigneeId: t.ref('assigneeId'),
        plannedStartDate: t.date('plannedStartDate'), plannedEndDate: t.date('plannedEndDate'),
        actualStartDate: t.date('actualStartDate'), actualEndDate: t.date('actualEndDate'),
        estimatedEffort: t.number('estimatedEffort', 0, MAX_EFFORT), actualEffort: t.number('actualEffort', 0, MAX_EFFORT),
        progress: t.number('progress', 0, 100), status: t.choice('status', STATUS, 'not_started'),
        priority: t.choice('priority', PRIORITY, 'medium'), notes: t.text('notes'),
        createdAt: t.time('createdAt', at), updatedAt: t.time('updatedAt', at),
      });
      const auto = U.round1(task.estimatedEffort * (1 - task.progress / 100));
      task.remainingEffort = t.number('remainingEffort', auto, MAX_EFFORT);
      task.remainingManual = typeof item.remainingManual === 'boolean' ? item.remainingManual : task.remainingEffort !== auto;
      if (task.plannedStartDate && task.plannedEndDate && task.plannedStartDate > task.plannedEndDate) errors.push(`${itemWhere}: 終了予定日が開始予定日より前です。`);
      if (task.actualStartDate && task.actualEndDate && task.actualStartDate > task.actualEndDate) errors.push(`${itemWhere}: 終了日が開始日より前です。`);
      if (task.assigneeId && !memberIds.has(task.assigneeId)) errors.push(`${itemWhere}: 担当者ID「${task.assigneeId}」が担当者情報にありません。`);
      return task;
    }) : [];
    const taskIds = unique(project.tasks, 'タスク');

    let hierarchyOk = !project.tasks.some((t) => !t.id) && taskIds.size === project.tasks.length;
    const byId = new Map(project.tasks.map((t) => [t.id, t]));
    project.tasks.forEach((t) => {
      if (t.parentId && !byId.has(t.parentId)) { errors.push(`${where}: タスク「${t.name}」の親ID「${t.parentId}」が存在しません。`); hierarchyOk = false; }
    });
    if (hierarchyOk) {
      for (const t of project.tasks) {
        const seen = new Set();
        let c = t;
        while (c && !seen.has(c.id)) { seen.add(c.id); c = byId.get(c.parentId); }
        if (c) { errors.push(`${where}: タスク「${t.name}」の親子関係が循環しています。`); hierarchyOk = false; break; }
        if (seen.size > MAX_DEPTH) { errors.push(`${where}: タスク「${t.name}」が${MAX_DEPTH}階層を超えています。`); hierarchyOk = false; break; }
      }
    }
    if (hierarchyOk) {
      const old = new Map(project.tasks.map((t) => [t.id, t.wbsId]));
      normalize(project);
      const renumbered = project.tasks.filter((t) => old.get(t.id) && old.get(t.id) !== t.wbsId).length;
      if (renumbered) warnings.push(`${where}: WBS IDは階層と並び順から自動採番するため、${renumbered}件の番号が変わります。`);
    }

    project.progressHistory = each('progressHistory', '進捗履歴', (h) => ({
      id: h.id('id'), taskId: h.id('taskId'), taskName: h.text('taskName'), at: h.time('at', at),
      before: h.number('before', 0, 100), after: h.number('after', 0, 100),
    }));
    if (source.baseline !== undefined && source.baseline !== null) {
      if (!isObject(source.baseline) || !Array.isArray(source.baseline.tasks)) errors.push(`${where}: 基準計画（baseline）の構造が正しくありません。`);
      else {
        project.baseline = {
          setAt: reader(source.baseline, `${where} 基準計画`, errors).time('setAt', at),
          tasks: source.baseline.tasks.map((b, i) => {
            const itemWhere = `${where} 基準計画${i + 1}`;
            if (!isObject(b)) { errors.push(`${itemWhere}: オブジェクトではありません。`); return null; }
            const br = reader(b, itemWhere, errors);
            return {
              taskId: br.id('taskId'), wbsId: br.text('wbsId'), name: br.text('name'), isParent: b.isParent === true,
              startDate: br.date('startDate'), endDate: br.date('endDate'), estimatedEffort: br.number('estimatedEffort', 0, MAX_EFFORT * 1000),
            };
          }),
        };
      }
    }
    if (source.settings !== undefined && source.settings !== null) {
      if (!isObject(source.settings)) errors.push(`${where}: 設定情報（settings）の構造が正しくありません。`);
      else {
        const sr = reader(source.settings, `${where} 設定`, errors);
        project.settings = {
          dueSoonDays: Math.round(sr.number('dueSoonDays', DEFAULT_SETTINGS.dueSoonDays, 365)),
          stagnantDays: Math.max(1, Math.round(sr.number('stagnantDays', DEFAULT_SETTINGS.stagnantDays, 365))),
          hiddenColumns: sr.list('hiddenColumns').filter((c) => typeof c === 'string'),
        };
      }
    }
    return project;
  }

  /* ---------- Excel / CSV 取り込み ---------- */
  const HEADERS = {
    wbsId: ['wbsid', 'wbs', 'wbs番号', 'wbsno', 'no', 'id', '番号', '項番'],
    category: ['大分類', '大項目', 'フェーズ', '工程'],
    subcategory: ['中分類', '中項目'],
    name: ['タスク', 'タスク名', '作業', '作業名', '作業内容', '小分類', '小項目', '項目', '名称'],
    assignee: ['担当者', '担当', '担当者名'],
    plannedStartDate: ['開始予定日', '開始予定', '予定開始日', '予定開始', '計画開始日'],
    plannedEndDate: ['終了予定日', '終了予定', '予定終了日', '予定終了', '計画終了日', '期限', '完了予定日'],
    estimatedEffort: ['想定工数', '予定工数', '見積工数', '計画工数', '工数'],
    actualStartDate: ['開始日', '実績開始日', '開始実績日', '開始実績', '実績開始'],
    actualEndDate: ['終了日', '実績終了日', '終了実績日', '終了実績', '実績終了', '完了日'],
    progress: ['進捗率', '進捗', '進捗度'],
    status: ['ステータス', '状態', '状況'],
    priority: ['優先度', '優先順位'],
    actualEffort: ['実績工数', '実工数'],
    remainingEffort: ['残工数', '残り工数'],
    notes: ['備考', 'メモ', 'コメント', '補足'],
  };
  const HEADER_LOOKUP = new Map([].concat(...Object.entries(HEADERS).map(([field, names]) => names.map((n) => [n, field]))));
  const normalizeHeader = (v) => String(v).normalize('NFKC').replace(/[（(\[【].*$/, '').replace(/[\s._\-:：]/g, '').toLowerCase();
  const STATUS_WORDS = {
    未着手: 'not_started', 未: 'not_started', 未開始: 'not_started', 進行中: 'in_progress', 着手中: 'in_progress', 作業中: 'in_progress',
    対応中: 'in_progress', 仕掛中: 'in_progress', 着手: 'in_progress', 完了: 'done', 済: 'done', 完: 'done', 終了: 'done', 保留: 'on_hold', 中断: 'on_hold', 停止: 'on_hold',
  };
  const PRIORITY_WORDS = { 高: 'high', 中: 'medium', 低: 'low' };

  function parseDelimited(text) {
    const source = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const delimiter = source.includes('\t') ? '\t' : ',';
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < source.length; i++) {
      const c = source[i];
      if (quoted) {
        if (c === '"' && source[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"' && cell === '') quoted = true;
      else if (c === delimiter) { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
    }
    row.push(cell);
    rows.push(row);
    return rows.map((r) => r.map((v) => v.trim())).filter((r) => r.some(Boolean));
  }
  function parseLooseDate(value) {
    const s = String(value).normalize('NFKC').trim();
    let m = s.match(/^(\d{4})\s*[/\-.年]\s*(\d{1,2})\s*[/\-.月]\s*(\d{1,2})日?(?:\s*[(（].*?[)）])?(?:[\sT]+\d{1,2}:\d{2}.*)?$/);
    if (m) {
      const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      return U.isIsoDate(iso) ? iso : null;
    }
    m = s.match(/^(\d{5})(?:\.\d+)?$/); // Excelのシリアル値
    if (m && Number(m[1]) >= 20000) return U.fromDayNumber(Number(m[1]) - 25569);
    return null;
  }

  /** Excelから貼り付けた表（TSV）またはCSVをタスクに変換する */
  function parseTable(text, existingMembers) {
    const table = parseDelimited(text);
    const headerIndex = table.slice(0, 20).findIndex((r) => {
      const fields = new Set(r.map((h) => HEADER_LOOKUP.get(normalizeHeader(h))).filter(Boolean));
      return fields.size >= 2 && (fields.has('name') || fields.has('category') || fields.has('subcategory'));
    });
    if (headerIndex < 0) throw new UserError('見出し行が見つかりません。「大分類」「中分類」「タスク」「担当者」「開始予定日」などの見出しを含めてください。');
    const columns = {};
    const unknown = [];
    table[headerIndex].forEach((h, i) => {
      const field = HEADER_LOOKUP.get(normalizeHeader(h));
      if (field && !(field in columns)) columns[field] = i;
      else if (h) unknown.push(h);
    });
    const warnings = [];
    if (unknown.length) warnings.push(`取り込まない列: ${unknown.join('、')}`);
    const body = table.slice(headerIndex + 1);
    const cellOf = (row, field) => (field in columns ? row[columns[field]] || '' : '');

    const progressCells = body.map((r) => toHalfWidth(cellOf(r, 'progress'))).filter(Boolean);
    const fraction = progressCells.length > 0 && progressCells.every((v) => !v.includes('%') && Number(v) <= 1) && progressCells.some((v) => Number(v) > 0);

    const project = createProject({ members: clone(existingMembers || []) });
    const memberByName = new Map(project.members.map((m) => [m.name, m]));
    const useWbsId = !('category' in columns) && !('subcategory' in columns) && 'wbsId' in columns;
    const byWbsId = new Map();
    let category = null;
    let subcategory = null;
    const find = (parentId, name) => project.tasks.find((t) => t.parentId === parentId && t.name === name);
    const add = (parentId, name) => { const t = createTask({ parentId, name }); project.tasks.push(t); return t; };

    const fill = (task, row, line) => {
      const warn = (message) => warnings.push(`${line}行目「${task.name}」: ${message}`);
      const assignee = cellOf(row, 'assignee');
      if (assignee) {
        if (!memberByName.has(assignee)) { const m = createMember({ name: assignee }); memberByName.set(assignee, m); project.members.push(m); }
        task.assigneeId = memberByName.get(assignee).id;
      }
      Object.keys(DATE_LABELS).forEach((f) => {
        const v = cellOf(row, f);
        if (!v || /^[-ー－―]$/.test(v)) return;
        task[f] = parseLooseDate(v);
        if (!task[f]) warn(`${DATE_LABELS[f]}「${v}」を日付として読み取れないため空欄にします。`);
      });
      [['plannedStartDate', 'plannedEndDate'], ['actualStartDate', 'actualEndDate']].forEach(([s, e]) => {
        if (task[s] && task[e] && task[s] > task[e]) { warn(`${DATE_LABELS[e]}が${DATE_LABELS[s]}より前のため、${DATE_LABELS[e]}を空欄にします。`); task[e] = null; }
      });
      const effort = (f) => {
        const v = toHalfWidth(cellOf(row, f)).replace(/人?日$/, '');
        if (!v) return null;
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0 && n <= MAX_EFFORT) return U.round1(n);
        warn(`${EFFORT_LABELS[f]}「${cellOf(row, f)}」を数値として読み取れないため0にします。`);
        return null;
      };
      task.estimatedEffort = effort('estimatedEffort') ?? 0;
      task.actualEffort = effort('actualEffort') ?? 0;
      const progressCell = toHalfWidth(cellOf(row, 'progress'));
      if (progressCell) {
        const n = Number(progressCell.replace('%', '')) * (fraction ? 100 : 1);
        if (Number.isFinite(n) && n >= 0 && n <= 100) task.progress = Math.round(n);
        else warn(`進捗率「${cellOf(row, 'progress')}」を読み取れないため0%にします。`);
      }
      const statusCell = cellOf(row, 'status');
      if (statusCell && !STATUS_WORDS[statusCell]) warn(`ステータス「${statusCell}」は未対応のため、進捗率から判定します。`);
      task.status = STATUS_WORDS[statusCell] || (task.progress >= 100 || task.actualEndDate ? 'done' : task.progress > 0 || task.actualStartDate ? 'in_progress' : 'not_started');
      if (task.status === 'done' && task.progress < 100) { if (progressCell) warn('ステータスが完了のため、進捗率を100%にします。'); task.progress = 100; }
      if (task.status !== 'done' && task.progress === 100) { warn('進捗率が100%のため、ステータスを完了にします。'); task.status = 'done'; }
      if (task.status === 'not_started' && task.progress > 0) { warn('進捗があるため、ステータスを進行中にします。'); task.status = 'in_progress'; }
      const priorityCell = cellOf(row, 'priority');
      if (priorityCell && !PRIORITY_WORDS[priorityCell]) warn(`優先度「${priorityCell}」は未対応のため「中」にします。`);
      task.priority = PRIORITY_WORDS[priorityCell] || 'medium';
      task.notes = cellOf(row, 'notes');
      const remaining = effort('remainingEffort');
      autoRemaining(task);
      if (remaining !== null && remaining !== task.remainingEffort) { task.remainingEffort = remaining; task.remainingManual = true; }
      recordProgress(project, task, 0);
    };

    body.forEach((row, i) => {
      const line = headerIndex + i + 2;
      const name = cellOf(row, 'name');
      if (useWbsId) {
        if (!name) return warnings.push(`${line}行目: 名称が空のため取り込みません。`);
        const wbsId = cellOf(row, 'wbsId').normalize('NFKC').replace(/[-－]/g, '.').replace(/\.$/, '');
        const parts = wbsId.split('.');
        let parent = null;
        for (let n = parts.length - 1; n > 0 && !parent; n--) parent = byWbsId.get(parts.slice(0, n).join('.'));
        if (parent && parent.depth >= MAX_DEPTH) {
          warnings.push(`${line}行目「${name}」: ${MAX_DEPTH}階層を超えるため、3階層目に取り込みます。`);
          while (parent.depth >= MAX_DEPTH) parent = parent.parent;
        }
        const task = add(parent ? parent.task.id : null, name);
        fill(task, row, line);
        if (wbsId) byWbsId.set(wbsId, { task, parent, depth: parent ? parent.depth + 1 : 1 });
        return;
      }
      const c = cellOf(row, 'category');
      const s = cellOf(row, 'subcategory');
      let created = null;
      if (c && (!category || category.name !== c)) {
        category = find(null, c);
        if (!category) category = created = add(null, c);
        subcategory = null;
      }
      if (s && (!subcategory || subcategory.name !== s)) {
        const parentId = category ? category.id : null;
        subcategory = find(parentId, s);
        if (!subcategory) subcategory = created = add(parentId, s);
      }
      if (name) fill(add((subcategory || category || { id: null }).id, name), row, line);
      else if (created) fill(created, row, line);
      else warnings.push(`${line}行目: タスク名がないため取り込みません。`);
    });
    if (!project.tasks.length) throw new UserError('取り込めるタスクがありません。');
    normalize(project);
    // 親になった行の進捗は子から集計されるため、履歴には末端タスクだけを残す
    const parents = new Set(project.tasks.map((t) => t.parentId));
    project.progressHistory = project.progressHistory.filter((h) => !parents.has(h.taskId));
    return { project, warnings };
  }

  /* ---------- サンプル ---------- */
  function createSample() {
    const day = U.today();
    const d = (n) => U.addDays(day, n);
    const members = [['佐藤 花子', '企画部', 'プロジェクトリーダー'], ['鈴木 一郎', '開発部', ''], ['高橋 美咲', 'デザイン部', ''], ['田中 健', '開発部', '']]
      .map(([name, department, notes]) => createMember({ name, department, notes }));
    const project = createProject({
      name: 'サンプル：社内ポータル刷新', description: '操作を試すためのサンプルデータです。不要になったら削除できます。',
      plannedStartDate: d(-35), plannedEndDate: d(45), owner: '佐藤 花子', members,
    });
    const tree = [
      ['要件定義', [
        ['現状調査', [['利用状況ヒアリング', 0, -35, -29, 4, 100, 4.5], ['課題の整理', 0, -28, -24, 3, 100, 3]]],
        ['要件整理', [['機能要件の作成', 0, -23, -15, 5, 100, 6], ['要件レビュー', 1, -14, -11, 2, 100, 1.5]]],
      ]],
      ['設計', [
        ['画面設計', [['ワイヤーフレーム作成', 2, -12, -5, 5, 100, 5], ['デザイン作成', 2, -6, 3, 8, 60, 5.5, 'high']]],
        ['システム設計', [['データ設計', 1, -10, -2, 4, 80, 4, 'high'], ['外部連携の方式検討', 3, -4, 6, 3, 30, 1]]],
      ]],
      ['開発', [
        ['フロントエンド', [['共通部品の実装', 1, 2, 12, 6, 0, 0], ['各画面の実装', 1, 10, 25, 12, 0, 0]]],
        ['データ移行', [['移行ツール作成', 3, -3, 8, 5, 0, 0, 'medium'], ['移行リハーサル', 3, 20, 27, 3, 0, 0, 'low', 'on_hold']]],
      ]],
      ['テスト・公開', [
        ['テスト', [['総合テスト', 3, 26, 36, 8, 0, 0, 'high'], ['利用部門の受入確認', 0, 34, 41, 4, 0, 0]]],
        ['公開', [['公開作業', 1, 42, 45, 2, 0, 0, 'high']]],
      ]],
    ];
    const noon = (iso) => new Date(`${iso}T12:00:00`).toISOString();
    const history = (task, before, after, date) => project.progressHistory.push({ id: U.uid('history'), taskId: task.id, taskName: task.name, at: noon(date), before, after });
    tree.forEach(([cat, subs]) => {
      const c = createTask({ name: cat });
      project.tasks.push(c);
      subs.forEach(([sub, leaves]) => {
        const s = createTask({ name: sub, parentId: c.id });
        project.tasks.push(s);
        leaves.forEach(([name, who, start, end, effort, progress, actual, priority, status]) => {
          const t = createTask({
            name, parentId: s.id, assigneeId: members[who].id, plannedStartDate: d(start), plannedEndDate: d(end),
            estimatedEffort: effort, progress, actualEffort: actual, priority: priority || 'medium',
            status: status || (progress === 100 ? 'done' : progress > 0 ? 'in_progress' : 'not_started'),
            actualStartDate: progress > 0 ? d(start) : null, actualEndDate: progress === 100 ? d(end) : null,
            remainingEffort: U.round1(effort * (1 - progress / 100)),
          });
          project.tasks.push(t);
          if (progress > 0) {
            const half = Math.round(progress / 20) * 10;
            const mid = Math.floor((start + Math.min(end, -1)) / 2);
            history(t, 0, half, d(mid));
            history(t, half, progress, d(Math.min(end, -1)));
          }
        });
      });
    });
    project.progressHistory.sort((a, b) => (a.at < b.at ? -1 : 1));
    normalize(project);
    setBaseline(project);
    return project;
  }

  WBS.model = {
    APP_NAME, SCHEMA_VERSION, MAX_DEPTH, LEVEL_NAMES, STATUS, PRIORITY, ROLLUP_FIELDS, DEFAULT_SETTINGS,
    createTask, createProject, createMember, normalize, findTask, descendants, depthOf, heightOf,
    calc, invalidate, summarize, alerts, progressSeries, setField, setFields, insertTask, deleteTasks, duplicateTask, moveTask, shiftTask,
    setBaseline, compareBaseline, clone, duplicateProject, buildExport, exportFileName, parseImport, parseTable, createSample,
  };
})(typeof window !== 'undefined' ? window : globalThis);
