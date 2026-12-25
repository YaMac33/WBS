/* データ管理・設定画面とプロジェクトの作成・編集・複製・削除 */
(function (global) {
  'use strict';
  const WBS = global.WBS;
  const { model: M, utils: U, store, db } = WBS;
  const { esc, icon, $, $$, UserError } = U;

  async function projectDialog(id) {
    const project = id ? store.all().find((p) => p.id === id) : M.createProject({ name: '' });
    const field = (name, label, type, extra) => `<label>${label}<input name="${name}" type="${type || 'text'}" value="${esc(project[name] ?? '')}" ${extra || ''}></label>`;
    const result = await U.openDialog({
      title: id ? 'プロジェクトの編集' : '新規プロジェクト',
      body: `<div class="form-grid"><label class="wide">プロジェクト名<input name="name" value="${esc(project.name)}" maxlength="200" required autofocus></label>
        <label class="wide">概要<textarea name="description" rows="3">${esc(project.description)}</textarea></label>
        ${field('plannedStartDate', '開始予定日', 'date', 'max="2999-12-31"')}${field('plannedEndDate', '終了予定日', 'date', 'max="2999-12-31"')}
        ${field('owner', '責任者')}</div>${id ? `<dl class="facts"><dt>プロジェクトID</dt><dd>${esc(project.id)}</dd><dt>作成日時</dt><dd>${U.formatDateTime(project.createdAt)}</dd><dt>更新日時</dt><dd>${U.formatDateTime(project.updatedAt)}</dd></dl>` : ''}`,
      actions: [{ id: 'cancel', label: 'キャンセル', cancel: true }, { id: 'ok', label: id ? '保存' : '作成', kind: 'primary', validate: async (dlg) => {
        if ($$('input', dlg).some((i) => i.validity.badInput)) throw new UserError('日付が最後まで入力されていません。');
        const values = Object.fromEntries(new FormData($('form', dlg)));
        values.name = values.name.trim();
        if (!values.name) throw new UserError('プロジェクト名を入力してください。');
        ['plannedStartDate', 'plannedEndDate'].forEach((k) => {
          values[k] = values[k] || null;
          if (values[k] && !U.isIsoDate(values[k])) throw new UserError('日付が正しくありません。');
        });
        if (values.plannedStartDate && values.plannedEndDate && values.plannedStartDate > values.plannedEndDate) throw new UserError('終了予定日は開始予定日以降にしてください。');
        if (id) {
          if (store.current().id !== id) store.select(id);
          store.commit((p) => { Object.assign(p, values); });
        } else await store.create({ ...project, ...values });
        return true;
      } }],
    });
    if (result && !id) { U.toast('プロジェクトを作成しました。', 'success'); location.hash = '#wbs'; }
  }
  async function duplicateProject(id) {
    const source = store.all().find((p) => p.id === id);
    await store.create(M.duplicateProject(source));
    U.toast(`「${source.name}」を複製し、複製したほうを開きました。`, 'success');
  }
  async function deleteProject(id) {
    const project = store.all().find((p) => p.id === id);
    const ok = await U.confirmDialog({
      title: 'プロジェクトの削除', danger: true, okLabel: '削除する', message: `「${project.name}」を削除しますか？`,
      details: `<p>タスク${project.tasks.length}行、担当者${project.members.length}名、進捗履歴${project.progressHistory.length}件が削除されます。</p><p>削除直前の内容は、この画面の「自動バックアップ」に残ります。</p>`,
    });
    if (!ok) return;
    await store.remove(id);
    U.toast('プロジェクトを削除しました。', 'success');
  }
  async function addSample() {
    await store.create(M.createSample());
    U.toast('サンプルプロジェクトを追加しました。', 'success');
  }

  function render(host) {
    const current = store.current();
    const s = current ? current.settings : null;
    host.innerHTML = `
      <div class="page-head"><div><h1>データ管理・設定</h1><p>データはこのブラウザの中だけに保存されます。定期的にJSONでバックアップしてください。</p></div></div>
      <section class="card flush"><div class="card-head"><h2>プロジェクト</h2><div class="button-row"><button type="button" class="btn" data-act="sample">サンプルを追加</button><button type="button" class="btn primary" data-act="new">${icon('plus')}新規プロジェクト</button></div></div>
        <div class="table-scroll"><table class="data" id="project-table"><thead><tr><th>プロジェクト名</th><th>責任者</th><th>期間</th><th class="num">タスク</th><th>進捗率</th><th>更新日時</th><th></th></tr></thead><tbody>${store.all().map((p) => { const { total } = M.calc(p); return `<tr data-project="${esc(p.id)}" class="${current.id === p.id ? 'selected' : ''}"><td><button type="button" class="link strong" data-row="select">${esc(p.name)}</button>${current.id === p.id ? ' <span class="chip in_progress">表示中</span>' : ''}</td><td>${esc(p.owner)}</td><td>${p.plannedStartDate || p.plannedEndDate ? `${U.formatDate(p.plannedStartDate) || '未定'} ～ ${U.formatDate(p.plannedEndDate) || '未定'}` : ''}</td><td class="num">${total.count}</td><td>${WBS.wbs.progressBar({ progress: total.progress, status: 'in_progress' })}</td><td>${U.formatDateTime(p.updatedAt)}</td><td class="actions"><button type="button" class="btn icon-btn" data-row="edit" aria-label="${esc(p.name)}を編集" title="編集">${icon('edit')}</button><button type="button" class="btn icon-btn" data-row="duplicate" aria-label="${esc(p.name)}を複製" title="複製">${icon('copy')}</button><button type="button" class="btn icon-btn" data-row="delete" aria-label="${esc(p.name)}を削除" title="削除">${icon('trash')}</button></td></tr>`; }).join('') || '<tr><td colspan="7">プロジェクトがありません。</td></tr>'}</tbody></table></div></section>
      <div class="grid-2">
        <section class="card"><h2>バックアップと復元</h2><div class="action-list">
          <div><span><b>JSONエクスポート</b>表示中のプロジェクトをすべての情報とともに書き出します。</span><button type="button" class="btn" data-act="export" ${current ? '' : 'disabled'}>${icon('download')}書き出す</button></div>
          <div><span><b>全プロジェクトをエクスポート</b>${store.all().length}件を1つのJSONにまとめます。</span><button type="button" class="btn" data-act="export-all" ${current ? '' : 'disabled'}>${icon('download')}書き出す</button></div>
          <div><span><b>JSONインポート</b>書き出したJSONから復元します。実行前に確認画面を表示します。</span><button type="button" class="btn" data-act="import">${icon('upload')}読み込む</button></div>
          <div><span><b>Excelの表を取り込む</b>コピーした表、またはCSVから取り込みます。</span><button type="button" class="btn" data-act="table">${icon('table')}取り込む</button></div></div></section>
        <section class="card"><h2>表示中のプロジェクトの設定</h2>${s ? `<form id="settings-form" class="form-grid one"><label>「期限間近」とみなす日数<input name="dueSoonDays" type="number" min="0" max="365" value="${s.dueSoonDays}"></label><label>「進捗停滞」とみなす日数（更新がない日数）<input name="stagnantDays" type="number" min="1" max="365" value="${s.stagnantDays}"></label></form>
          <div class="action-list"><div><span><b>基準計画</b>${current.baseline ? `${U.formatDateTime(current.baseline.setAt)} に設定` : '未設定'}</span><button type="button" class="btn" data-act="baseline" ${current.tasks.length ? '' : 'disabled'}>${icon('flag')}${current.baseline ? '更新' : '設定'}</button></div></div>` : '<p class="empty-note">プロジェクトがありません。</p>'}</section>
      </div>
      <section class="card flush"><div class="card-head"><div><h2>自動バックアップ</h2><p class="card-note">全件置換とプロジェクト削除の直前の内容です。復元すると新しいプロジェクトとして追加します。</p></div></div><div id="backup-list"><p class="empty-note">読み込み中…</p></div></section>
      <section class="card"><h2>保存領域</h2><div id="storage-info"></div></section>`;

    const actions = {
      new: () => projectDialog(), sample: addSample, export: WBS.io.exportCurrent, 'export-all': WBS.io.exportAll,
      import: WBS.io.importJson, table: WBS.io.importTable, baseline: () => WBS.analytics.setBaseline(),
      select: (id) => store.select(id), edit: projectDialog, duplicate: duplicateProject, delete: deleteProject,
    };
    $$('[data-act]', host).forEach((b) => b.addEventListener('click', () => guard(() => actions[b.dataset.act]())));
    $$('[data-row]', host).forEach((b) => b.addEventListener('click', () => guard(() => actions[b.dataset.row](b.closest('tr').dataset.project))));
    const form = $('#settings-form', host);
    if (form) {
      form.addEventListener('submit', (event) => event.preventDefault());
      form.addEventListener('change', (event) => {
        const { name, min, max, value } = event.target;
        const n = Number(value);
        if (value === '' || !Number.isInteger(n) || n < Number(min) || n > Number(max)) {
          U.toast(`${min}～${max}の整数で入力してください。`, 'error');
          event.target.value = store.current().settings[name];
          return;
        }
        store.commit((p) => { p.settings[name] = n; });
      });
    }
    renderBackups($('#backup-list', host));
    renderStorage($('#storage-info', host));
  }
  /** 保存を伴う操作の失敗を画面に知らせる */
  async function guard(fn) {
    try { await fn(); } catch (error) {
      console.error(error);
      U.toast(`処理に失敗しました。${error.message || ''}`, 'error');
    }
  }
  async function renderBackups(node) {
    let backups;
    try { backups = (await db.loadBackups()).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)); } catch (error) { node.innerHTML = `<p class="empty-note">読み込めませんでした。${esc(error.message)}</p>`; return; }
    if (!node.isConnected) return;
    if (!backups.length) { node.innerHTML = '<p class="empty-note">自動バックアップはまだありません。</p>'; return; }
    node.innerHTML = `<div class="table-scroll"><table class="data"><thead><tr><th>日時</th><th>プロジェクト</th><th class="num">タスク</th><th>理由</th><th></th></tr></thead><tbody>${backups.map((b, i) => `<tr data-index="${i}"><td>${U.formatDateTime(b.createdAt)}</td><td>${esc(b.projectName)}</td><td class="num">${b.taskCount}行</td><td>${esc(b.reason)}</td><td class="actions"><button type="button" class="btn small" data-backup="restore">復元</button><button type="button" class="btn small" data-backup="export">書き出す</button><button type="button" class="btn small" data-backup="delete">削除</button></td></tr>`).join('')}</tbody></table></div>`;
    $$('[data-backup]', node).forEach((b) => b.addEventListener('click', () => guard(async () => {
      const backup = backups[Number(b.closest('tr').dataset.index)];
      if (b.dataset.backup === 'export') return WBS.io.exportProjects([backup.project], backup.projectName);
      if (b.dataset.backup === 'restore') {
        await store.create({ ...M.clone(backup.project), id: U.uid('project'), name: `${backup.projectName}（復元）` });
        return U.toast('新しいプロジェクトとして復元しました。', 'success');
      }
      if (await U.confirmDialog({ title: 'バックアップの削除', danger: true, okLabel: '削除する', message: `${U.formatDateTime(backup.createdAt)} の「${backup.projectName}」のバックアップを削除しますか？`, details: '<p>削除したバックアップは元に戻せません。</p>' })) {
        await db.deleteBackup(backup.id);
        await renderBackups(node);
      }
      return undefined;
    })));
  }
  async function renderStorage(node) {
    const storage = navigator.storage;
    let persisted = false;
    let usage = '';
    try {
      persisted = !!(storage && storage.persisted && (await storage.persisted()));
      if (storage && storage.estimate) { const e = await storage.estimate(); usage = `使用量 約${(e.usage / 1048576).toFixed(1)}MB`; }
    } catch (error) { console.warn(error); }
    if (!node.isConnected) return;
    node.innerHTML = `<div class="action-list"><div><span><b>${persisted ? 'データの保護：有効' : 'データの保護：未設定'}</b>${persisted ? 'ブラウザが空き容量を確保するために、データを自動で消すことはありません。' : '端末の空き容量が不足すると、ブラウザがデータを消す場合があります。'}${esc(usage)}</span>${persisted || !(storage && storage.persist) ? '' : '<button type="button" class="btn" id="persist">保護を有効にする</button>'}</div></div><p class="card-note">閲覧履歴やサイトデータを消去すると、保存したデータも消えます。別の端末やブラウザで使うには、JSONを書き出して読み込んでください。</p>`;
    const button = $('#persist', node);
    if (button) button.addEventListener('click', async () => {
      const ok = await storage.persist();
      U.toast(ok ? 'データの保護を有効にしました。' : 'ブラウザが許可しませんでした。JSONでの定期的なバックアップをおすすめします。', ok ? 'success' : 'error');
      renderStorage(node);
    });
  }

  WBS.settings = { render, projectDialog, addSample, guard };
})(window);
