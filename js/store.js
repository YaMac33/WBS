/* アプリの状態管理と自動保存
 * 変更はすべて commit() を通し、「画面の状態を更新 → 直列化された保存キューで保存」の順に処理する。
 */
(function (global) {
  'use strict';
  const WBS = (global.WBS = global.WBS || {});
  const { model: M, db, utils: U } = WBS;
  const UNDO_LIMIT = 50;

  const projects = new Map(); // id → project（rev は含めない）
  const revs = new Map(); // id → 保存済みの更新番号
  const undoStacks = new Map(); // id → {undo:[], redo:[]}
  const collapsed = new Map(); // id → Set(taskId)
  const dirty = new Set();
  const listeners = { change: [], status: [] };
  let currentId = null;
  let running = null;
  let status = { state: 'saved', message: '', at: null };
  let conflictId = null;
  const channel = global.BroadcastChannel ? new BroadcastChannel('wbs-manager') : null;

  const emit = (type) => listeners[type].forEach((fn) => fn());
  const on = (type, fn) => listeners[type].push(fn);
  const current = () => projects.get(currentId) || null;
  const all = () => [...projects.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));

  function setStatus(state, message) {
    status = { state, message: message || '', at: state === 'saved' ? new Date().toISOString() : status.at };
    emit('status');
  }
  function adopt(record) {
    const { rev, ...project } = record;
    projects.set(project.id, project);
    revs.set(project.id, rev || 0);
  }

  async function init() {
    await db.open();
    (await db.loadProjects()).forEach(adopt);
    const initialized = await db.getMeta('initialized');
    if (!projects.size && !initialized) {
      const sample = M.createSample();
      await create(sample, { silent: true });
    }
    if (!initialized) await db.setMeta('initialized', true);
    const saved = await db.getMeta('currentProjectId');
    currentId = projects.has(saved) ? saved : all().length ? all()[0].id : null;
    for (const id of projects.keys()) {
      const ids = await db.getMeta(`collapsed:${id}`);
      if (Array.isArray(ids)) collapsed.set(id, new Set(ids));
    }
  }

  /* ---------- 保存キュー ---------- */
  function queueSave(id) {
    dirty.add(id);
    setStatus('saving');
    if (!running) {
      running = drain().finally(() => {
        running = null;
        if (dirty.size && status.state === 'saving') queueSave(dirty.values().next().value);
      });
    }
    return running;
  }
  /** 保存中に届いた変更は次の周回でまとめて保存する（同時に走る保存は常に1つ） */
  async function drain() {
    await Promise.resolve(); // 同じ処理内の連続した変更を1回にまとめる
    const failed = new Set();
    let failure = null;
    for (;;) {
      const id = [...dirty].find((x) => !failed.has(x));
      if (!id) break;
      if (!projects.has(id)) { dirty.delete(id); continue; }
      const snapshot = M.clone(projects.get(id));
      dirty.delete(id);
      try {
        const saved = await db.write({ puts: [{ project: snapshot, rev: revs.get(id) || 0 }] });
        saved.forEach((rev, key) => revs.set(key, rev));
        notifyOtherTabs(id);
      } catch (error) {
        dirty.add(id);
        failed.add(id);
        console.error('保存に失敗しました', error);
        if (error instanceof db.ConflictError) conflictId = id;
        failure = { state: error instanceof db.ConflictError ? 'conflict' : 'error', message: describe(error) };
      }
    }
    if (failure) setStatus(failure.state, failure.message);
    else setStatus('saved');
  }
  function describe(error) {
    if (error && error.name === 'QuotaExceededError') return 'ブラウザの保存容量が不足しています。';
    return (error && error.message) || '保存に失敗しました。';
  }
  const retrySave = () => { if (dirty.size && !running) queueSave(dirty.values().next().value); return running; };
  /** 未保存の変更をすべて保存し終えるまで待つ。失敗していれば例外。 */
  async function flush() {
    if (dirty.size && !running) retrySave();
    if (running) await running;
    if (dirty.size) throw new U.UserError(`未保存の変更があるため続行できません。${status.message}`);
  }
  const hasUnsaved = () => dirty.size > 0 || !!running;

  /* ---------- 変更 ---------- */
  const stacks = (id) => {
    if (!undoStacks.has(id)) undoStacks.set(id, { undo: [], redo: [] });
    return undoStacks.get(id);
  };
  /** fn(project) で現在のプロジェクトを変更する。例外が出たら変更前に戻し、false を返したら何もしない。 */
  function commit(fn) {
    const project = current();
    const before = JSON.stringify(project);
    let result;
    try {
      M.invalidate(project);
      result = fn(project);
      M.normalize(project);
    } catch (error) {
      projects.set(currentId, JSON.parse(before));
      throw error;
    }
    M.invalidate(project);
    if (result === false || JSON.stringify(project) === before) return result;
    project.updatedAt = new Date().toISOString();
    const stack = stacks(currentId);
    stack.undo.push(before);
    if (stack.undo.length > UNDO_LIMIT) stack.undo.shift();
    stack.redo = [];
    queueSave(currentId);
    emit('change');
    return result;
  }
  function travel(from, to) {
    const stack = stacks(currentId);
    if (!currentId || !stack[from].length) return false;
    stack[to].push(JSON.stringify(current()));
    const project = JSON.parse(stack[from].pop());
    project.updatedAt = new Date().toISOString();
    projects.set(currentId, project);
    queueSave(currentId);
    emit('change');
    return true;
  }

  /* ---------- プロジェクト ---------- */
  function select(id) {
    if (!projects.has(id)) return;
    currentId = id;
    db.setMeta('currentProjectId', id).catch((error) => console.error(error));
    emit('change');
  }
  /** 追加するプロジェクト（1件または複数）を1トランザクションで保存してから画面に反映する */
  async function create(items, { silent, select: selectAfter } = {}) {
    const list = (Array.isArray(items) ? items : [items]).map((p) => (projects.has(p.id) ? { ...p, id: U.uid('project') } : p));
    const saved = await db.write({ puts: list.map((project) => ({ project, rev: 0 })) });
    list.forEach((p) => { projects.set(p.id, p); revs.set(p.id, saved.get(p.id)); notifyOtherTabs(p.id); });
    if (selectAfter !== false && !silent) select(list[0].id);
    else if (!silent) emit('change');
    return list;
  }
  const makeBackup = (project, reason) => ({ id: U.uid('backup'), createdAt: new Date().toISOString(), reason, projectName: project.name, taskCount: project.tasks.length, project: M.clone(project) });

  /** 現在のプロジェクトを置き換える。控えの作成と置換は同じトランザクションで行う。 */
  async function replaceCurrent(incoming) {
    await flush();
    const existing = current();
    const next = { ...incoming, id: existing.id, updatedAt: new Date().toISOString() };
    const saved = await db.write({ puts: [{ project: next, rev: revs.get(existing.id) }], backups: [makeBackup(existing, '全件置換インポートの直前')] });
    projects.set(existing.id, next);
    revs.set(existing.id, saved.get(existing.id));
    undoStacks.delete(existing.id);
    notifyOtherTabs(existing.id);
    emit('change');
  }
  async function remove(id) {
    await flush();
    await db.write({ deletes: [id], backups: [makeBackup(projects.get(id), 'プロジェクト削除の直前')] });
    [projects, revs, undoStacks, collapsed].forEach((m) => m.delete(id));
    notifyOtherTabs(id);
    if (currentId === id) {
      currentId = all().length ? all()[0].id : null;
      if (currentId) db.setMeta('currentProjectId', currentId).catch((error) => console.error(error));
    }
    emit('change');
  }

  /* ---------- 他のタブとの同期 ---------- */
  function notifyOtherTabs(id) { if (channel) channel.postMessage({ id }); }
  async function reload(id) {
    const record = await db.loadProject(id);
    if (dirty.has(id)) return; // 未保存の変更がある場合は保存時の競合検知に任せる
    if (record && revs.get(id) === record.rev) return;
    if (record) adopt(record);
    else { projects.delete(id); revs.delete(id); }
    undoStacks.delete(id);
    if (!projects.has(currentId)) currentId = all().length ? all()[0].id : null;
    emit('change');
  }
  if (channel) {
    channel.onmessage = ({ data }) => {
      const attempt = () => (WBS.isBusy && WBS.isBusy() ? setTimeout(attempt, 1000) : reload(data.id).catch((error) => console.error(error)));
      attempt();
    };
  }
  /** choice: 'reload'（最新を読み込む） | 'copy'（この画面の内容を別プロジェクトとして残す） */
  async function resolveConflict(choice) {
    const id = conflictId;
    if (!id) return;
    if (choice === 'copy') {
      const mine = { ...M.clone(projects.get(id)), id: U.uid('project') };
      mine.name = `${mine.name}（競合した編集内容）`;
      await create(mine, { select: false });
    }
    dirty.delete(id);
    conflictId = null;
    await reload(id);
    setStatus('saved');
    if (dirty.size) retrySave();
  }

  /* ---------- 折りたたみ状態 ---------- */
  const collapsedSet = () => {
    if (!collapsed.has(currentId)) collapsed.set(currentId, new Set());
    return collapsed.get(currentId);
  };
  function setCollapsed(ids, value) {
    const set = collapsedSet();
    ids.forEach((id) => (value ? set.add(id) : set.delete(id)));
    db.setMeta(`collapsed:${currentId}`, [...set]).catch((error) => console.error(error));
    emit('change');
  }

  WBS.store = {
    init, on, current, all, commit, select, create, replaceCurrent, remove, flush, retrySave, hasUnsaved, resolveConflict,
    undo: () => travel('undo', 'redo'), redo: () => travel('redo', 'undo'),
    canUndo: () => !!currentId && stacks(currentId).undo.length > 0, canRedo: () => !!currentId && stacks(currentId).redo.length > 0,
    isCollapsed: (id) => collapsedSet().has(id), setCollapsed,
    get status() { return status; },
  };
})(window);
