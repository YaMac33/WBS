// 実行: node --test tests/model.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../js/utils.js');
require('../js/model.js');
const { model: M, utils: U } = globalThis.WBS;

const today = U.today();
const d = (n) => U.addDays(today, n);
function build(spec) {
  const p = M.createProject({ name: 'テスト' });
  const add = (items, parentId) => items.forEach(({ kids, ...v }) => { const t = M.insertTask(p, v, { parentId }); if (kids) add(kids, t.id); });
  add(spec, null);
  return p;
}
const byName = (p, name) => p.tasks.find((t) => t.name === name);
const row = (p, name) => { M.invalidate(p); return M.calc(p).rows.get(byName(p, name).id); };

test('親の進捗率は想定工数の加重平均、工数がすべて0なら単純平均', () => {
  const p = build([{ name: 'A', kids: [
    { name: 'B', kids: [{ name: 'b1', estimatedEffort: 1, progress: 100, status: 'done' }, { name: 'b2', estimatedEffort: 3, progress: 0 }] },
    { name: 'C', kids: [{ name: 'c1', estimatedEffort: 6, progress: 50, status: 'in_progress' }] }] },
  { name: 'Z', kids: [{ name: 'z1', progress: 100, status: 'done' }, { name: 'z2', progress: 50, status: 'in_progress' }] }]);
  assert.equal(row(p, 'B').progress, 25);
  assert.equal(row(p, 'A').progress, 40); // (4*25 + 6*50)/10
  assert.equal(row(p, 'Z').progress, 75);
  assert.equal(M.calc(p).total.progress, 40);
  assert.equal(row(p, 'A').status, 'in_progress');
  assert.throws(() => M.setField(p, byName(p, 'B').id, 'progress', '10'), /自動集計/);
});

test('工数差異 = 実績 + 残 - 想定', () => {
  const p = build([{ name: 'x', estimatedEffort: 5, actualEffort: 4, remainingEffort: 3, remainingManual: true }]);
  assert.equal(row(p, 'x').effortVariance, 2);
  assert.equal(M.calc(p).total.forecastEffort, 7);
  assert.equal(M.alerts(p).overrun.length, 1);
});

test('ステータス・進捗率・残工数・実績日・履歴が連動する', () => {
  const p = build([{ name: 'x' }]);
  const { id } = p.tasks[0];
  M.setField(p, id, 'estimatedEffort', '１０');
  assert.equal(p.tasks[0].remainingEffort, 10);
  M.setField(p, id, 'progress', '40%');
  assert.deepEqual([p.tasks[0].status, p.tasks[0].remainingEffort, p.tasks[0].actualStartDate], ['in_progress', 6, today]);
  M.setField(p, id, 'status', 'done');
  assert.deepEqual([p.tasks[0].progress, p.tasks[0].remainingEffort, p.tasks[0].actualEndDate], [100, 0, today]);
  M.setField(p, id, 'status', 'in_progress');
  assert.deepEqual([p.tasks[0].progress, p.tasks[0].remainingEffort, p.tasks[0].actualEndDate], [40, 6, null]);
  M.setField(p, id, 'remainingEffort', '9');
  M.setField(p, id, 'progress', 60);
  assert.equal(p.tasks[0].remainingEffort, 9); // 手入力した残工数は保つ
  M.setField(p, id, 'remainingEffort', '');
  assert.equal(p.tasks[0].remainingEffort, 4);
  assert.deepEqual(p.progressHistory.map((h) => [h.before, h.after]), [[0, 40], [40, 100], [100, 40], [40, 60]]);
  for (const bad of ['101', '-1', 'abc']) assert.throws(() => M.setField(p, id, 'progress', bad), U.UserError);
  assert.throws(() => M.setField(p, id, 'estimatedEffort', '-1'), U.UserError);
});

test('日付の前後関係を守り、開始日を後ろへ動かすと期間を保つ', () => {
  const p = build([{ name: 'x', plannedStartDate: '2026-01-01', plannedEndDate: '2026-01-10' }]);
  const { id } = p.tasks[0];
  assert.throws(() => M.setField(p, id, 'plannedEndDate', '2025-12-31'), U.UserError);
  assert.throws(() => M.setField(p, id, 'plannedEndDate', '2026-02-30'), U.UserError);
  M.setField(p, id, 'plannedStartDate', '2026-02-01');
  assert.equal(p.tasks[0].plannedEndDate, '2026-02-10');
});

test('フォームからの一括更新', () => {
  const p = build([{ name: 'x', estimatedEffort: 2 }]);
  const { id } = p.tasks[0];
  const form = (v) => ({ ...Object.fromEntries(Object.entries(p.tasks[0]).map(([k, x]) => [k, String(x ?? '')])), assigneeId: null, remainingEffort: '', ...v });
  M.setFields(p, id, form({ actualStartDate: '2026-01-05', actualEndDate: '2026-01-07' }));
  assert.deepEqual([p.tasks[0].status, p.tasks[0].actualStartDate, p.tasks[0].actualEndDate], ['done', '2026-01-05', '2026-01-07']);
  M.setFields(p, id, form({ status: 'in_progress', actualStartDate: '2026-01-04' }));
  assert.deepEqual([p.tasks[0].status, p.tasks[0].actualStartDate, p.tasks[0].actualEndDate], ['in_progress', '2026-01-04', null]);
  M.setFields(p, id, form({ status: 'done', actualStartDate: '2026-01-03' }));
  assert.deepEqual([p.tasks[0].status, p.tasks[0].actualStartDate, p.tasks[0].actualEndDate], ['done', '2026-01-03', today]);
  assert.throws(() => M.setFields(p, id, form({ plannedStartDate: '2026-03-02', plannedEndDate: '2026-03-01' })), U.UserError);
});

test('並び替え・階層変更で内部IDは変わらずWBS IDだけ採番し直す', () => {
  const p = build([{ name: 'A', kids: [{ name: 'a1' }, { name: 'a2', kids: [{ name: 'a2x' }] }] }, { name: 'B' }]);
  const ids = p.tasks.map((t) => t.id).sort();
  const wbs = () => p.tasks.map((t) => `${t.wbsId} ${t.name}`);
  M.moveTask(p, byName(p, 'a2').id, byName(p, 'a1').id, 'before');
  assert.deepEqual(wbs(), ['1 A', '1.1 a2', '1.1.1 a2x', '1.2 a1', '2 B']);
  M.moveTask(p, byName(p, 'a2').id, byName(p, 'B').id, 'child');
  assert.deepEqual(wbs(), ['1 A', '1.1 a1', '2 B', '2.1 a2', '2.1.1 a2x']);
  assert.throws(() => M.moveTask(p, byName(p, 'B').id, byName(p, 'a2').id, 'child'), /配下/);
  assert.throws(() => M.moveTask(p, byName(p, 'B').id, byName(p, 'A').id, 'child'), /3階層/);
  M.shiftTask(p, byName(p, 'a2').id, 'outdent');
  assert.deepEqual(wbs(), ['1 A', '1.1 a1', '2 B', '3 a2', '3.1 a2x']);
  assert.equal(M.shiftTask(p, byName(p, 'A').id, 'up'), false);
  assert.deepEqual(p.tasks.map((t) => t.id).sort(), ids);
  assert.equal(M.deleteTasks(p, [byName(p, 'a2').id]), 2);
  const copy = M.duplicateTask(p, byName(p, 'A').id);
  assert.deepEqual(wbs(), ['1 A', '1.1 a1', '2 A（コピー）', '2.1 a1', '3 B']);
  assert.equal(p.tasks[3].parentId, copy.id);
});

test('遅延・アラート・予定進捗率', () => {
  const p = build([
    { name: '超過', plannedStartDate: d(-9), plannedEndDate: d(-1) }, { name: '今日まで', plannedStartDate: d(-1), plannedEndDate: today },
    { name: '7日後', plannedStartDate: d(1), plannedEndDate: d(7) }, { name: '8日後', plannedStartDate: d(1), plannedEndDate: d(8) },
    { name: '停滞', status: 'in_progress', progress: 10, actualStartDate: d(-7) }, { name: '済', status: 'done', progress: 100, plannedEndDate: d(-3) }]);
  const a = M.alerts(p);
  const names = (list) => list.map((r) => r.name);
  assert.deepEqual(names(a.overdue), ['超過']);
  assert.deepEqual(names(a.dueSoon), ['今日まで', '7日後']);
  assert.deepEqual(names(a.notStarted), ['超過', '今日まで']);
  assert.deepEqual(names(a.stagnant), ['停滞']);
  const q = build([{ name: 'h', plannedStartDate: d(-4), plannedEndDate: d(5) }]);
  assert.equal(M.calc(q).total.plannedProgress, 50);
});

test('書き出したJSONを読み込むと完全に一致する', () => {
  const p = M.createSample();
  p.tasks[2].notes = '改行\nと"引用符"、絵文字🚀 <b>';
  p.settings.hiddenColumns = ['notes'];
  const result = M.parseImport(`\uFEFF${JSON.stringify(M.buildExport([p]))}`);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.data.projects[0], p);
  assert.equal(M.exportFileName('設計/開発:A', '2026-12-25'), 'WBS_設計_開発_A_20261225.json');
});

test('指示書の参考構造を読み込める', () => {
  const json = { appName: 'WBS Manager', schemaVersion: 1, exportedAt: '2026-12-25T00:00:00.000Z', projects: [{ id: 'project-001', name: 'サンプルプロジェクト', tasks: [{ id: 'task-001', wbsId: '1.1', parentId: null, name: '要件定義', assigneeId: null, plannedStartDate: '2026-01-01', plannedEndDate: '2026-01-10', actualStartDate: null, actualEndDate: null, estimatedEffort: 5, actualEffort: 0, remainingEffort: 5, progress: 0, status: 'not_started', priority: 'medium', notes: '' }] }] };
  const r = M.parseImport(JSON.stringify(json));
  assert.deepEqual(r.errors, []);
  assert.equal(r.data.projects[0].tasks[0].id, 'task-001');
  assert.equal(r.warnings.length, 1);
});

test('不正なJSONを拒否する', () => {
  const base = () => JSON.parse(JSON.stringify(M.buildExport([M.createSample()])));
  const cases = {
    形式: 'これはJSONではない', 配列: '[]',
    アプリ名: (j) => { j.appName = 'Other'; }, 将来版: (j) => { j.schemaVersion = 2; }, 版なし: (j) => { delete j.schemaVersion; },
    プロジェクトなし: (j) => { j.projects = []; }, タスクなし: (j) => { delete j.projects[0].tasks; }, 名称なし: (j) => { delete j.projects[0].tasks[0].name; },
    ID重複: (j) => { j.projects[0].tasks[1].id = j.projects[0].tasks[0].id; }, 親なし: (j) => { j.projects[0].tasks[1].parentId = 'nope'; },
    循環: (j) => { j.projects[0].tasks[0].parentId = j.projects[0].tasks[1].id; }, 日付: (j) => { j.projects[0].tasks[2].plannedStartDate = '2026-02-30'; },
    期間: (j) => { j.projects[0].tasks[2].plannedStartDate = '2999-01-01'; }, 進捗: (j) => { j.projects[0].tasks[2].progress = 120; },
    工数: (j) => { j.projects[0].tasks[2].estimatedEffort = '5'; }, 状態: (j) => { j.projects[0].tasks[2].status = 'constructor'; },
    担当者: (j) => { j.projects[0].tasks[2].assigneeId = 'x'; }, 階層超過: (j) => { j.projects[0].tasks.push({ id: 'deep', name: '深い', parentId: j.projects[0].tasks[2].id }); },
    基準計画: (j) => { j.projects[0].baseline = []; },
  };
  for (const [name, change] of Object.entries(cases)) {
    let text = change;
    if (typeof change === 'function') { const j = base(); change(j); text = JSON.stringify(j); }
    const r = M.parseImport(text);
    assert.ok(r.errors.length > 0, name);
    assert.equal(r.data, null, name);
  }
});

test('Excelの表を取り込む', () => {
  const tsv = ['プロジェクト計画', '大分類\t中分類\tタスク\t担当者\t開始予定日\t終了予定日\t想定工数(人日)\t進捗率\tステータス\t備考',
    '設計\t画面\t一覧\t佐藤\t2026/1/5\t2026年1月9日\t3\t100%\t完了\t"1行目\n2行目"', '\t\t詳細\t鈴木\t46030\t2026/1/20\t2.5\t50%\t進行中\t',
    '\tDB\t設計書\t佐藤\t1/5\t\t\t\t\t', '開発\t\t\t\t\t\t\t\t\t', '\t\t実装\t\t2026/2/9\t2026/2/1\tx\t\t\t'].join('\r\n');
  const { project, warnings } = M.parseTable(tsv);
  assert.deepEqual(project.tasks.map((t) => `${t.wbsId} ${t.name}`), ['1 設計', '1.1 画面', '1.1.1 一覧', '1.1.2 詳細', '1.2 DB', '1.2.1 設計書', '2 開発', '2.1 実装']);
  const [, , a, b] = project.tasks;
  assert.deepEqual([a.plannedEndDate, a.progress, a.status, a.notes, a.remainingEffort], ['2026-01-09', 100, 'done', '1行目\n2行目', 0]);
  assert.deepEqual([b.plannedStartDate, b.estimatedEffort, b.remainingEffort], ['2026-01-08', 2.5, 1.3]);
  assert.equal(project.members.length, 2);
  assert.equal(warnings.length, 3);
  const w = M.parseTable('WBS ID,タスク名,進捗率\n1,企画,\n1.1,調査,0.5\n1.1.1,聞き取り,1\n2,開発,0').project;
  assert.deepEqual(w.tasks.map((t) => `${t.wbsId}:${t.progress}`), ['1:0', '1.1:50', '1.1.1:100', '2:0']);
  assert.deepEqual(M.parseImport(JSON.stringify(M.buildExport([project]))).errors, []);
  assert.throws(() => M.parseTable('a\tb\n1\t2'), U.UserError);
});

test('基準計画は予定を変更しても変わらない', () => {
  const p = M.createSample();
  const before = JSON.stringify(p.baseline);
  const leaf = M.calc(p).leaves[5];
  M.setField(p, leaf.id, 'plannedEndDate', U.addDays(leaf.plannedEndDate, 3));
  M.setField(p, leaf.id, 'estimatedEffort', 9);
  M.deleteTasks(p, [p.tasks[2].id]);
  M.invalidate(p);
  assert.equal(JSON.stringify(p.baseline), before);
  const items = M.compareBaseline(p);
  const item = items.find((x) => x.row && x.row.id === leaf.id);
  assert.deepEqual([item.type, item.endDiff], ['changed', 3]);
  assert.equal(items.filter((x) => x.type === 'removed').length, 1);
});

test('進捗の推移は履歴から復元し、最終値は現在の進捗率と一致する', () => {
  const p = M.createSample();
  const { planned, actual } = M.progressSeries(p);
  assert.equal(actual[actual.length - 1].date, today);
  assert.ok(Math.abs(actual[actual.length - 1].value - M.calc(p).total.progress) < 1e-9);
  assert.equal(actual[0].value, 0);
  assert.equal(planned[0].value, 0);
  assert.equal(planned[planned.length - 1].value, 100);
  assert.deepEqual(M.progressSeries(build([])), { planned: [], actual: [] });
});
