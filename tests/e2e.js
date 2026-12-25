// ブラウザでの動作確認。実行: node tests/e2e.js [URL] （Playwright が必要。URL省略時はローカルで /WBS/ 配下に配信する）
// SHOTS=出力先 を指定すると各画面のスクリーンショットを保存する
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const serve = () => new Promise((resolve) => {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.split('?')[0]).replace(/^\/WBS\//, '') || 'index.html';
    const file = path.join(ROOT, name);
    if (!req.url.startsWith('/WBS/') || !file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    return fs.createReadStream(file).pipe(res);
  }).listen(0, () => resolve({ server, url: `http://localhost:${server.address().port}/WBS/` }));
});

(async () => {
  const local = process.argv[2] ? null : await serve();
  const url = process.argv[2] || local.url;
  const browser = await chromium.launch({ env: { ...process.env, LC_ALL: 'C.UTF-8' } });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Tokyo', locale: 'ja-JP', acceptDownloads: true });
  context.setDefaultTimeout(5000);
  const page = await context.newPage();
  const problems = [];
  const watch = (p) => {
    p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
    p.on('pageerror', (e) => problems.push(String(e)));
    p.on('requestfailed', (r) => problems.push(`失敗: ${r.url()}`));
    p.on('response', (r) => { if (r.status() >= 400) problems.push(`${r.status()}: ${r.url()}`); });
  };
  watch(page);
  let passed = 0;
  let failed = 0;
  const step = async (name, fn) => {
    try { await fn(); passed++; console.log(`ok   ${name}`); } catch (error) {
      failed++;
      console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 12).join('\n     ')}`);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/fail-${failed}.png` });
      await page.reload();
    }
  };
  const shot = async (name, p = page) => { if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
  const saved = (p = page) => p.waitForFunction(() => document.querySelector('#save-status.saved') && !WBS.store.hasUnsaved());
  const stored = async (p = page) => { await saved(p); return p.evaluate(() => WBS.db.loadProject(WBS.store.current().id)); };
  const go = async (view) => { await page.click(`#nav a[data-view=${view}]`); await page.waitForSelector(`#main.view-${view}`); };
  const rowOf = (name) => page.locator('.wbs-table tbody tr', { has: page.locator(`.name-text[title="${name}"]`) });
  const cell = (name, key) => rowOf(name).locator(`td[data-key="${key}"]`);
  const edit = async (name, key, value) => { await cell(name, key).dblclick(); await page.locator('td.editing input, td.editing textarea').fill(value); await page.keyboard.press('Enter'); };
  const pick = async (name, key, label) => { await cell(name, key).dblclick(); await page.locator('td.editing select').selectOption({ label }); };
  const task = async (name) => (await stored()).tasks.find((t) => t.name === name);
  const ok = () => page.click('dialog[open] footer .btn:last-child');
  const chooseFile = async (trigger, file) => { const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger()]); await chooser.setFiles(file); };
  const jsonFile = (name, data) => ({ name, mimeType: 'application/json', buffer: Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)) });

  await step('起動し、初回はサンプルが表示される', async () => {
    await page.goto(url);
    await page.waitForSelector('.kpis');
    assert.match(await page.locator('#project-select').innerText(), /サンプル/);
    await saved();
  });
  await step('ダッシュボードの集計がWBSと一致する', async () => {
    const kpis = await page.locator('.kpis .kpi strong').allInnerTexts();
    assert.deepEqual(kpis.map((k) => k.replace(/\s/g, '')), ['15件', '5件', '3件', '6件', '1件', '38%', '74.0人日', '30.5人日']);
    await shot('1-dashboard');
  });
  await step('6画面すべてを開ける', async () => {
    for (const v of ['wbs', 'gantt', 'members', 'analytics', 'settings']) { await go(v); await shot(`2-${v}`); }
  });

  await step('タスクを追加できる（ダイアログ）', async () => {
    await go('wbs');
    await page.click('.toolbar [data-act=add]');
    await page.fill('dialog [name=name]', '追加した作業');
    await page.selectOption('dialog [name=parentId]', { label: '　3.1 フロントエンド' });
    await page.fill('dialog [name=plannedStartDate]', '2026-12-01');
    await page.fill('dialog [name=plannedEndDate]', '2026-12-10');
    await page.fill('dialog [name=estimatedEffort]', '4.5');
    await shot('3-dialog');
    await ok();
    const t = await task('追加した作業');
    assert.deepEqual([t.wbsId, t.estimatedEffort, t.remainingEffort, t.plannedEndDate], ['3.1.3', 4.5, 4.5, '2026-12-10']);
  });
  await step('行内で子タスクを追加し、そのまま名称を入力できる', async () => {
    await rowOf('公開').hover();
    await rowOf('公開').locator('[data-add-child]').click();
    await page.locator('td.editing input').fill('公開後の確認');
    await page.keyboard.press('Enter');
    assert.equal((await task('公開後の確認')).wbsId, '4.2.2');
  });
  await step('インライン編集（日付・工数・担当者・進捗・ステータス・備考）', async () => {
    await edit('追加した作業', 'plannedEndDate', '2026-12-20');
    await edit('追加した作業', 'estimatedEffort', '10');
    await edit('追加した作業', 'progress', '30');
    await pick('追加した作業', 'assigneeId', '田中 健');
    await pick('追加した作業', 'priority', '高');
    await edit('追加した作業', 'notes', '日本語の備考 <script>alert(1)</script>');
    const t = await task('追加した作業');
    assert.deepEqual([t.plannedEndDate, t.estimatedEffort, t.progress, t.remainingEffort, t.status, t.priority], ['2026-12-20', 10, 30, 7, 'in_progress', 'high']);
    assert.ok(t.assigneeId);
    assert.match(t.notes, /<script>/);
  });
  await step('親の進捗率が加重平均で更新され、直接は編集できない', async () => {
    // 共通部品6人日0% + 各画面12人日0% + 追加10人日30% = 300/28 ≒ 11%
    assert.equal(await cell('フロントエンド', 'progress').innerText(), '11%');
    await cell('フロントエンド', 'progress').dblclick();
    assert.equal(await page.locator('td.editing').count(), 0);
  });
  await step('キーボードだけで編集・移動できる', async () => {
    await cell('追加した作業', 'name').click();
    await page.keyboard.type('Key input');
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('td.active').getAttribute('data-key'), 'assigneeId');
    assert.ok(await task('Key input'));
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('F2');
    await page.keyboard.type('追加した作業');
    await page.keyboard.press('Escape');
    assert.ok(await task('Key input'));
    await edit('Key input', 'name', '追加した作業');
  });
  await step('編集中に別のセルや見出しをクリックしても、確定とクリックの両方が効く', async () => {
    await cell('追加した作業', 'actualEffort').dblclick();
    await page.locator('td.editing input').fill('2');
    await cell('要件レビュー', 'notes').click();
    assert.equal(await page.locator('td.active').getAttribute('data-key'), 'notes');
    assert.equal((await task('追加した作業')).actualEffort, 2);
    await cell('追加した作業', 'actualEffort').dblclick();
    await page.locator('td.editing input').fill('3');
    await rowOf('要件レビュー').locator('[data-check]').click();
    assert.equal(await page.locator('.selection-bar b').innerText(), '1行を選択中');
    assert.equal((await task('追加した作業')).actualEffort, 3);
    await page.click('[data-act=unselect]');
  });
  await step('不正な値は保存しない', async () => {
    await edit('追加した作業', 'progress', '150');
    await page.waitForSelector('.toast.error');
    await page.keyboard.press('Escape');
    assert.equal((await task('追加した作業')).progress, 30);
  });
  await step('複製・移動・階層変更', async () => {
    const menu = async (name, label) => { await rowOf(name).hover(); await rowOf(name).locator('[data-menu]').click(); await page.click(`.menu button:has-text("${label}")`); };
    const { id } = await task('追加した作業');
    await menu('追加した作業', '複製');
    assert.equal((await task('追加した作業（コピー）')).wbsId, '3.1.4');
    await menu('追加した作業', '上へ移動');
    assert.equal((await task('追加した作業')).wbsId, '3.1.2');
    await menu('追加した作業（コピー）', '階層を上げる');
    assert.equal((await task('追加した作業（コピー）')).wbsId, '3.2');
    assert.equal((await task('追加した作業')).id, id);
  });
  await step('ドラッグ＆ドロップで並び替えできる', async () => {
    await rowOf('共通部品の実装').locator('.grip').dragTo(rowOf('各画面の実装'), { targetPosition: { x: 300, y: 31 } });
    assert.deepEqual([(await task('追加した作業')).wbsId, (await task('各画面の実装')).wbsId, (await task('共通部品の実装')).wbsId], ['3.1.1', '3.1.2', '3.1.3']);
    await rowOf('共通部品の実装').locator('.grip').dragTo(rowOf('データ移行'), { targetPosition: { x: 300, y: 17 } });
    assert.match((await task('共通部品の実装')).wbsId, /^3\.3\./);
  });
  await step('折りたたみ状態は再読み込み後も残る', async () => {
    const before = await page.locator('.wbs-table tbody tr').count();
    await rowOf('設計').locator('[data-toggle]').click();
    const after = await page.locator('.wbs-table tbody tr').count();
    assert.ok(after < before);
    await page.waitForTimeout(200);
    await page.reload();
    await page.waitForSelector('.wbs-table tbody tr');
    assert.equal(await page.locator('.wbs-table tbody tr').count(), after);
    await page.click('[data-act=expand]');
  });
  await step('検索・フィルタ・ソート・列の表示切り替え', async () => {
    await page.fill('#wbs-search', '移行');
    assert.match(await page.locator('.table-summary').innerText(), /中 3件/);
    await page.fill('#wbs-search', '');
    await page.check('#wbs-delayed');
    assert.equal(await rowOf('データ設計').count(), 1);
    await page.uncheck('#wbs-delayed');
    await page.click('[data-act=filters]');
    await page.selectOption('[data-filter=status]', 'done');
    await page.selectOption('[data-filter=category]', { label: '1 要件定義' });
    assert.match(await page.locator('.table-summary').innerText(), /中 4件/);
    await shot('4-filter');
    await page.click('.filter-panel [data-act=clear]');
    await page.click('[data-act=filters]');
    await page.click('[data-sort=estimatedEffort]');
    await page.click('[data-sort=estimatedEffort]');
    assert.equal(await page.locator('.wbs-table tbody tr').first().locator('td[data-key=estimatedEffort]').innerText(), '12.0');
    await page.click('[data-act=unsort]');
    await page.click('[data-act=columns]');
    await page.uncheck('dialog input[value=notes]');
    await page.uncheck('dialog input[value=category]');
    await ok();
    assert.equal(await page.locator('[data-sort=notes], [data-sort=category]').count(), 0);
    assert.ok(await rowOf('要件定義').isVisible());
    await page.click('#undo');
    assert.equal(await page.locator('[data-sort=notes], [data-sort=category]').count(), 2);
  });
  await step('一括変更と一括削除（確認あり）、元に戻す', async () => {
    for (const n of ['総合テスト', '利用部門の受入確認']) await rowOf(n).locator('[data-check]').check();
    await page.selectOption('[data-bulk=assigneeId]', { label: '鈴木 一郎' });
    await page.selectOption('[data-bulk=status]', 'on_hold');
    const [a, b] = [await task('総合テスト'), await task('利用部門の受入確認')];
    assert.ok(a.assigneeId === b.assigneeId && a.status === 'on_hold' && b.status === 'on_hold');
    await page.click('[data-act=bulk-delete]');
    await page.click('dialog footer .btn:first-child');
    assert.ok(await task('総合テスト'));
    await page.click('[data-act=bulk-delete]');
    await ok();
    assert.equal(await task('総合テスト'), undefined);
    await page.click('#undo');
    assert.ok(await task('総合テスト'));
  });
  await step('1件削除には確認が必要', async () => {
    await rowOf('追加した作業（コピー）').hover();
    await rowOf('追加した作業（コピー）').locator('[data-menu]').click();
    await page.click('.menu .danger');
    await page.waitForSelector('dialog');
    await ok();
    assert.equal(await task('追加した作業（コピー）'), undefined);
  });
  await step('連続した編集のあとに再読み込みしても、すべて残っている', async () => {
    const before = await page.evaluate(() => {
      const { store, model } = WBS;
      const { id } = store.current().tasks.find((t) => t.name === '追加した作業');
      for (let i = 1; i <= 60; i++) store.commit((p) => { model.setField(p, id, 'progress', i); });
      return JSON.stringify(store.current());
    });
    await saved();
    await page.reload();
    await page.waitForSelector('.wbs-table tbody tr');
    assert.equal(await page.evaluate(() => JSON.stringify(WBS.store.current())), before);
  });

  await step('ガント: 進捗と日程が一覧と連動し、ドラッグで日程を変えられる', async () => {
    await go('gantt');
    const bar = page.locator('[data-bar]', { hasNot: page.locator('x') }).and(page.locator('[aria-label^="デザイン作成"]'));
    const before = await task('デザイン作成');
    await bar.scrollIntoViewIfNeeded();
    const drag = async (from, days) => {
      const box = await bar.boundingBox();
      const x = from === 'move' ? box.x + box.width / 2 : from === 'end' ? box.x + box.width - 3 : box.x + 3;
      await page.mouse.move(x, box.y + 8);
      await page.mouse.down();
      await page.mouse.move(x + days * 15, box.y + 8);
      await page.mouse.move(x + days * 30, box.y + 8);
      await page.mouse.up();
    };
    const shift = (iso, n) => page.evaluate(([i, d]) => WBS.utils.addDays(i, d), [iso, n]);
    await drag('move', 2);
    let after = await task('デザイン作成');
    assert.deepEqual([after.plannedStartDate, after.plannedEndDate], [await shift(before.plannedStartDate, 2), await shift(before.plannedEndDate, 2)]);
    await drag('end', 3);
    after = await task('デザイン作成');
    assert.deepEqual([after.plannedStartDate, after.plannedEndDate], [await shift(before.plannedStartDate, 2), await shift(before.plannedEndDate, 5)]);
    await go('wbs');
    assert.equal(await cell('デザイン作成', 'plannedEndDate').innerText(), after.plannedEndDate.replace(/-/g, '/'));
    await go('gantt');
    for (const s of ['week', 'month', 'day']) {
      await page.click(`[data-scale=${s}]`);
      assert.ok(await page.locator('.gantt-today').count());
      if (s !== 'day') await shot(`5-gantt-${s}`);
    }
    await page.check('#show-baseline');
    assert.ok(await page.locator('.base-bar').count());
    await shot('5-gantt-day');
    await page.uncheck('#show-baseline');
  });
  await step('進捗の変更がダッシュボード・担当者・分析に反映される', async () => {
    await go('wbs');
    await edit('追加した作業', 'progress', '100');
    const expected = await page.evaluate(() => { const c = WBS.model.calc(WBS.store.current()); return { done: c.total.done, progress: WBS.utils.formatPercent(c.total.progress), actual: WBS.utils.formatEffort(c.total.actualEffort) }; });
    await go('dashboard');
    const kpis = (await page.locator('.kpis .kpi strong').allInnerTexts()).map((k) => k.replace(/\s/g, ''));
    assert.deepEqual([kpis[1], kpis[5], kpis[7]], [`${expected.done}件`, expected.progress, `${expected.actual}人日`]);
    await go('members');
    const member = page.locator('.members-table tbody tr', { hasText: '田中 健' });
    await member.locator('[data-select]').click();
    const own = await page.evaluate(() => { const p = WBS.store.current(); const m = p.members.find((x) => x.name === '田中 健'); return WBS.model.calc(p).leaves.filter((r) => r.assigneeId === m.id).map((r) => r.name); });
    assert.deepEqual(await page.locator('#member-tasks [data-task]').allInnerTexts(), own);
    assert.equal(Number(await member.locator('td').nth(2).innerText()), own.length);
    await go('analytics');
    assert.match(await page.locator('#history-table tbody tr').first().innerText(), /追加した作業\s+60%\s+100%/);
  });
  await step('担当者を追加・編集・削除できる', async () => {
    await go('members');
    await page.click('.page-head [data-act=add]');
    await page.fill('dialog [name=name]', '山本 進');
    await ok();
    await page.click('[aria-label="山本 進を編集"]');
    await page.fill('dialog [name=department]', '品質管理部');
    await ok();
    assert.equal((await stored()).members.find((m) => m.name === '山本 進').department, '品質管理部');
    await page.click('[aria-label="山本 進を削除"]');
    await ok();
    assert.equal((await stored()).members.length, 4);
  });
  await step('基準計画は確認のうえで更新される', async () => {
    await go('analytics');
    const before = (await stored()).baseline.setAt;
    await page.click('#baseline [data-act=baseline]');
    await page.click('dialog footer .btn:first-child');
    assert.equal((await stored()).baseline.setAt, before);
    await page.click('#baseline [data-act=baseline]');
    await ok();
    assert.notEqual((await stored()).baseline.setAt, before);
    assert.match(await page.locator('#baseline').innerText(), /変更はありません/);
  });

  let exported;
  await step('JSONを書き出せる（ファイル名・日本語）', async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
    assert.match(download.suggestedFilename(), /^WBS_サンプル：社内ポータル刷新_\d{8}\.json$/);
    exported = fs.readFileSync(await download.path(), 'utf8');
    const data = JSON.parse(exported);
    assert.deepEqual([data.appName, data.schemaVersion, data.projects.length], ['WBS Manager', 1, 1]);
    assert.ok(exported.includes('要件定義'));
    for (const key of ['members', 'tasks', 'progressHistory', 'baseline', 'settings']) assert.ok(data.projects[0][key], key);
  });
  const core = (p) => { const { id, rev, updatedAt, ...rest } = p; return rest; };
  await step('JSONを新規プロジェクトとして追加し、完全に復元できる', async () => {
    const original = await stored();
    await chooseFile(() => page.click('#import'), jsonFile('b.json', exported));
    await page.waitForSelector('dialog .choices');
    await shot('6-import');
    await ok();
    await page.waitForSelector('dialog', { state: 'detached' });
    const copy = await stored();
    assert.notEqual(copy.id, original.id);
    assert.deepEqual(core(copy), core(original));
    assert.equal(await page.locator('#project-select option').count(), 2);
  });
  await step('全件置換は現在のプロジェクトだけを置き換え、直前の内容を控える', async () => {
    const current = await stored();
    const data = JSON.parse(exported);
    data.projects[0].name = '置換後';
    data.projects[0].tasks = data.projects[0].tasks.slice(0, 3);
    await chooseFile(() => page.click('#import'), jsonFile('r.json', data));
    await page.check('dialog input[value=replace]');
    await ok();
    await page.waitForSelector('dialog', { state: 'detached' });
    await page.reload();
    await page.waitForSelector('#main > *');
    const after = await stored();
    assert.deepEqual([after.id, after.name, after.tasks.length], [current.id, '置換後', 3]);
    assert.equal(await page.locator('#project-select option').count(), 2);
    const backups = await page.evaluate(() => WBS.db.loadBackups());
    const { rev, ...before } = current;
    assert.deepEqual(backups[0].project, before);
  });
  await step('不正なJSON・キャンセルでは既存データが変わらない', async () => {
    const dump = () => page.evaluate(async () => JSON.stringify(await WBS.db.loadProjects()));
    const before = await dump();
    const broken = JSON.parse(exported);
    broken.projects[0].tasks[1].parentId = 'missing';
    const future = { ...JSON.parse(exported), schemaVersion: 99 };
    for (const [data, message] of [['{こわれた', /JSONとして読み取れません/], [broken, /親ID/], [future, /新しいバージョン/]]) {
      await chooseFile(() => page.click('#import'), jsonFile('x.json', data));
      await page.waitForSelector('dialog .error-list');
      assert.match(await page.locator('dialog .error-list').innerText(), message);
      await ok();
    }
    await chooseFile(() => page.click('#import'), jsonFile('x.json', exported));
    await page.click('dialog footer .btn:first-child');
    assert.equal(await dump(), before);
  });
  await step('書き込みに失敗したインポートは既存データを壊さない', async () => {
    const dump = () => page.evaluate(async () => JSON.stringify([await WBS.db.loadProjects(), WBS.store.current()]));
    const before = await dump();
    await page.evaluate(() => { window.realPut = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function put(v) { if (this.name === 'projects') throw new DOMException('full', 'QuotaExceededError'); return window.realPut.call(this, v); }; });
    await chooseFile(() => page.click('#import'), jsonFile('x.json', exported));
    await page.check('dialog input[value=replace]');
    await ok();
    await page.waitForSelector('.dialog-error:not([hidden])');
    await page.click('dialog footer .btn:first-child');
    await page.evaluate(() => { IDBObjectStore.prototype.put = window.realPut; });
    assert.equal(await dump(), before);
    problems.length = 0; // 意図的に起こしたエラー
  });
  await step('保存エラーを表示し、再試行で保存できる', async () => {
    await go('wbs');
    await page.evaluate(() => { IDBObjectStore.prototype.put = function put() { throw new DOMException('full', 'QuotaExceededError'); }; });
    await page.click('[data-act=add-root]');
    await page.locator('td.editing input').fill('失敗中の編集');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#banner:not([hidden])');
    assert.match(await page.locator('#banner').innerText(), /保存できていません.*容量/s);
    await page.evaluate(() => { IDBObjectStore.prototype.put = window.realPut; });
    await page.click('[data-banner=retry]');
    assert.ok(await task('失敗中の編集'));
    assert.ok(await page.locator('#banner').isHidden());
    problems.length = 0;
  });
  await step('別タブの更新を反映し、同時編集では上書きせず選択を求める', async () => {
    const other = await context.newPage();
    watch(other);
    await other.goto(`${url}#wbs`);
    await other.waitForSelector('.wbs-table tbody tr');
    await edit('失敗中の編集', 'name', 'タブ1の編集');
    await saved();
    await other.waitForSelector('.name-text[title="タブ1の編集"]');
    // タブ2が通知を受け取れない状態で古い内容から編集した場合
    await other.evaluate(() => { WBS.isBusy = () => true; });
    await edit('タブ1の編集', 'name', 'タブ1の2回目');
    await saved();
    await other.evaluate(() => WBS.store.commit((p) => { WBS.model.setField(p, p.tasks[0].id, 'name', 'タブ2の編集'); }));
    await other.waitForSelector('#save-status.conflict');
    assert.ok(await task('タブ1の2回目'));
    await other.click('[data-banner=copy]');
    await other.waitForSelector('#save-status.saved');
    const names = await other.evaluate(async () => (await WBS.db.loadProjects()).map((p) => [p.name, p.tasks.map((t) => t.name)]));
    assert.ok(names.some(([n, t]) => n.includes('競合') && t.includes('タブ2の編集')));
    assert.ok(names.some(([, t]) => t.includes('タブ1の2回目') && !t.includes('タブ2の編集')));
    await other.close();
    problems.length = 0;
  });
  await step('プロジェクトの作成・編集・複製・切り替え・削除・バックアップからの復元', async () => {
    await go('settings');
    await page.click('[data-act=new]');
    await page.fill('dialog [name=name]', '新規案件');
    await ok();
    await page.waitForSelector('#main.view-wbs .table-empty:not([hidden])');
    await page.click('[data-act=add-root]');
    await page.locator('td.editing input').fill('新規案件の作業');
    await page.keyboard.press('Enter');
    await saved();
    await go('settings');
    const line = (name) => page.locator('#project-table tr', { has: page.getByRole('button', { name, exact: true }) });
    await page.click('[aria-label="新規案件を編集"]');
    await page.fill('dialog [name=owner]', '責任者A');
    await ok();
    await page.click('[aria-label="新規案件を複製"]');
    await line('新規案件（コピー）').waitFor();
    await line('新規案件（コピー）').locator('[data-row=delete]').click();
    await ok();
    await line('新規案件（コピー）').waitFor({ state: 'detached' });
    await page.locator('#backup-list tr', { hasText: '新規案件（コピー）' }).locator('[data-backup=restore]').click();
    await line('新規案件（コピー）（復元）').waitFor();
    await page.selectOption('#project-select', { label: '新規案件' });
    const p = await stored();
    assert.deepEqual([p.owner, p.tasks.map((t) => t.name)], ['責任者A', ['新規案件の作業']]);
    await page.reload();
    await page.waitForSelector('#project-table');
    assert.equal(await page.evaluate(() => WBS.store.current().name), '新規案件');
    await shot('7-settings');
  });
  await step('Excelの表を貼り付けて取り込める', async () => {
    await page.click('[data-act=table]');
    await page.fill('#paste-area', '大分類\t中分類\tタスク\t担当者\t開始予定日\t終了予定日\t想定工数\t進捗率\n企画\t調査\t市場調査\t佐藤\t2026/12/1\t2026/12/5\t3\t100%\n\t\t競合調査\t鈴木\t2026/12/6\t2026/12/9\t2\t50%');
    await ok();
    await page.waitForSelector('dialog .preview');
    await shot('8-excel');
    await ok();
    await page.waitForSelector('#main.view-wbs');
    const p = await stored();
    assert.deepEqual(p.tasks.map((t) => `${t.wbsId} ${t.name} ${t.progress}`), ['1 企画 0', '1.1 調査 0', '1.1.1 市場調査 100', '1.1.2 競合調査 50']);
    assert.equal(await cell('調査', 'progress').innerText(), '80%');
  });
  await step('1000タスクでも編集の反映が速い', async () => {
    const ms = await page.evaluate(async () => {
      const { model: M, store } = WBS;
      const p = M.createProject({ name: '大規模' });
      for (let a = 0; a < 10; a++) { const x = M.createTask({ name: `大${a}` }); p.tasks.push(x); for (let b = 0; b < 10; b++) { const y = M.createTask({ name: `中${b}`, parentId: x.id }); p.tasks.push(y); for (let c = 0; c < 9; c++) p.tasks.push(M.createTask({ name: `作業${a}-${b}-${c}`, parentId: y.id, estimatedEffort: 1, plannedStartDate: '2026-12-01', plannedEndDate: '2026-12-20' })); } }
      M.normalize(p);
      await store.create(p);
      const { id } = store.current().tasks[500];
      const t0 = performance.now();
      for (let i = 1; i <= 5; i++) store.commit((q) => { M.setField(q, id, 'notes', `n${i}`); });
      document.body.offsetHeight;
      return (performance.now() - t0) / 5;
    });
    console.log(`     1回の編集あたり ${ms.toFixed(0)}ms（1010行）`);
    assert.ok(ms < 300);
    await saved();
    await go('gantt');
    await page.selectOption('#project-select', { label: '新規案件' });
  });

  await step('スマートフォンで基本操作ができる', async () => {
    const { devices } = require('playwright');
    const phone = await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined, timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
    const m = await phone.newPage();
    watch(m);
    await m.goto(url);
    await m.waitForSelector('.kpis');
    assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#main').scrollWidth <= document.querySelector('#main').clientWidth));
    await shot('9-m-dashboard', m);
    for (const v of ['wbs', 'gantt', 'members', 'analytics', 'settings']) {
      await m.tap('#menu');
      await m.tap(`#nav a[data-view=${v}]`);
      await m.waitForSelector(`#main.view-${v}`);
      await m.waitForTimeout(100);
      await shot(`9-m-${v}`, m);
      assert.ok(await m.evaluate(() => document.querySelector('#main').scrollWidth <= document.querySelector('#main').clientWidth), v);
    }
    await m.tap('#menu');
    await m.tap('#nav a[data-view=wbs]');
    await m.tap('.toolbar [data-act=add]');
    await m.fill('dialog [name=name]', 'スマホから追加');
    await shot('9-m-dialog', m);
    await m.tap('dialog footer .btn.primary');
    await saved(m);
    assert.ok((await stored(m)).tasks.some((t) => t.name === 'スマホから追加'));
    const c = m.locator('tr', { has: m.locator('.name-text[title="スマホから追加"]') }).locator('td[data-key=name]');
    await c.locator('.name-text').tap();
    if (!(await m.locator('td.editing').count())) await c.locator('.name-text').tap();
    await m.locator('td.editing input').fill('スマホで編集');
    await m.keyboard.press('Enter');
    assert.ok((await stored(m)).tasks.some((t) => t.name === 'スマホで編集'));
    await phone.close();
  });
  await step('コンソールエラー・読み込み失敗がない', async () => assert.deepEqual(problems, []));

  console.log(`\n${passed}件成功 / ${failed}件失敗`);
  await browser.close();
  if (local) local.server.close();
  process.exit(failed ? 1 : 0);
})();
