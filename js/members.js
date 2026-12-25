/* 担当者管理画面 */
(function (global) {
  'use strict';
  const WBS = global.WBS;
  const { model: M, utils: U, store } = WBS;
  const { esc, icon, $, $$, UserError } = U;
  let selectedId = null;

  function render(host) {
    const project = store.current();
    const { leaves } = M.calc(project);
    const entries = project.members.map((m) => ({ ...m, rows: leaves.filter((r) => r.assigneeId === m.id) }));
    const none = leaves.filter((r) => !r.assigneeId);
    if (none.length) entries.push({ id: 'none', name: '未割当', department: '', notes: '担当者が決まっていないタスク', rows: none });
    entries.forEach((e) => { e.sum = M.summarize(e.rows); });
    const chosen = entries.find((e) => e.id === selectedId) || entries[0] || null;
    if (chosen) selectedId = chosen.id;

    host.innerHTML = `
      <div class="page-head"><div><h1>担当者管理</h1><p>担当者を選ぶと、担当タスクを下に表示します。集計は子を持たないタスクが対象です。</p></div><button type="button" class="btn primary" data-act="add">${icon('plus')}担当者を追加</button></div>
      ${entries.length ? `<section class="card flush"><div class="table-scroll"><table class="data members-table"><thead><tr><th>担当者</th><th>所属・部署</th><th class="num">担当</th><th class="num">完了</th><th class="num">進行中</th><th class="num">未着手</th><th class="num">保留</th><th class="num">遅延</th><th class="num">想定工数</th><th class="num">実績工数</th><th class="num">残工数</th><th>進捗率</th><th>備考</th><th></th></tr></thead>
        <tbody>${entries.map((e) => `<tr data-member="${esc(e.id)}" class="${chosen.id === e.id ? 'selected' : ''}"><td><button type="button" class="link strong" data-select aria-pressed="${chosen.id === e.id}">${esc(e.name)}</button></td><td>${esc(e.department)}</td><td class="num">${e.sum.count}</td><td class="num">${e.sum.done}</td><td class="num">${e.sum.inProgress}</td><td class="num">${e.sum.notStarted}</td><td class="num">${e.sum.onHold}</td><td class="num ${e.sum.delayed ? 'late-text' : ''}">${e.sum.delayed}</td><td class="num">${U.formatEffort(e.sum.estimatedEffort)}</td><td class="num">${U.formatEffort(e.sum.actualEffort)}</td><td class="num">${U.formatEffort(e.sum.remainingEffort)}</td><td>${WBS.wbs.progressBar({ progress: e.sum.progress, status: 'in_progress' })}</td><td class="wrap">${esc(e.notes)}</td><td class="actions">${e.id === 'none' ? '' : `<button type="button" class="btn icon-btn" data-edit aria-label="${esc(e.name)}を編集">${icon('edit')}</button><button type="button" class="btn icon-btn" data-delete aria-label="${esc(e.name)}を削除">${icon('trash')}</button>`}</td></tr>`).join('')}</tbody></table></div></section>
      <section class="card flush"><div class="card-head"><h2>${esc(chosen.name)}のタスク（${chosen.rows.length}件）</h2><button type="button" class="btn small" data-act="open">WBS一覧で開く</button></div>
        ${chosen.rows.length ? `<div class="table-scroll"><table class="data" id="member-tasks"><thead><tr><th>WBS ID</th><th>分類</th><th>タスク</th><th>開始予定日</th><th>終了予定日</th><th class="num">想定工数</th><th class="num">実績工数</th><th class="num">残工数</th><th>進捗率</th><th>ステータス</th></tr></thead><tbody>${chosen.rows.map((r) => `<tr><td>${esc(r.wbsId)}</td><td>${esc(r.ancestors.map((a) => a.name).join(' / '))}</td><td><button type="button" class="link" data-task="${esc(r.id)}">${esc(r.name)}</button></td><td>${U.formatDate(r.plannedStartDate)}</td><td class="${r.delayed ? 'late-text' : ''}">${U.formatDate(r.plannedEndDate)}</td><td class="num">${U.formatEffort(r.estimatedEffort)}</td><td class="num">${U.formatEffort(r.actualEffort)}</td><td class="num">${U.formatEffort(r.remainingEffort)}</td><td>${WBS.wbs.progressBar(r)}</td><td class="nowrap">${WBS.wbs.statusChip(r)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty-note">担当しているタスクはありません。</p>'}</section>`
    : '<div class="table-empty"><p>担当者が登録されていません。</p><button type="button" class="btn primary" data-act="add">担当者を追加</button></div>'}`;

    $$('[data-act="add"]', host).forEach((b) => b.addEventListener('click', () => memberDialog()));
    const open = $('[data-act="open"]', host);
    if (open) open.addEventListener('click', () => WBS.wbs.showAssignee(selectedId));
    $$('[data-task]', host).forEach((b) => b.addEventListener('click', () => WBS.wbs.editDialog(b.dataset.task)));
    $$('tr[data-member]', host).forEach((tr) => {
      const id = tr.dataset.member;
      tr.addEventListener('click', (event) => {
        if (event.target.closest('[data-edit]')) memberDialog(id);
        else if (event.target.closest('[data-delete]')) removeMember(id);
        else { selectedId = id; render(host); const b = $(`tr[data-member="${CSS.escape(id)}"] [data-select]`, host); if (b) b.focus({ preventScroll: true }); }
      });
    });
  }

  async function memberDialog(id) {
    const member = store.current().members.find((m) => m.id === id) || M.createMember();
    await U.openDialog({
      title: id ? '担当者の編集' : '担当者の追加', size: 'small',
      body: `<div class="form-grid one"><label>担当者名<input name="name" value="${esc(member.name)}" maxlength="100" required autofocus></label><label>所属・部署（任意）<input name="department" value="${esc(member.department)}" maxlength="100"></label><label>備考<textarea name="notes" rows="3">${esc(member.notes)}</textarea></label></div>`,
      actions: [{ id: 'cancel', label: 'キャンセル', cancel: true }, { id: 'ok', label: '保存', kind: 'primary', validate: (dlg) => {
        const values = Object.fromEntries(new FormData($('form', dlg)));
        values.name = values.name.trim();
        if (!values.name) throw new UserError('担当者名を入力してください。');
        if (store.current().members.some((m) => m.id !== member.id && m.name === values.name)) throw new UserError('同じ名前の担当者が登録されています。区別できる名前にしてください。');
        selectedId = member.id;
        store.commit((p) => {
          const target = p.members.find((m) => m.id === member.id);
          if (target) Object.assign(target, values);
          else p.members.push({ ...member, ...values });
        });
        return true;
      } }],
    });
  }
  async function removeMember(id) {
    const project = store.current();
    const member = project.members.find((m) => m.id === id);
    const count = project.tasks.filter((t) => t.assigneeId === id).length;
    const ok = await U.confirmDialog({
      title: '担当者の削除', danger: true, okLabel: '削除する', message: `「${member.name}」を削除しますか？`,
      details: count ? `<p>担当している${count}件のタスクは「未割当」になります。タスク自体は削除されません。</p>` : '',
    });
    if (!ok) return;
    store.commit((p) => {
      p.members = p.members.filter((m) => m.id !== id);
      p.tasks.forEach((t) => { if (t.assigneeId === id) t.assigneeId = null; });
    });
    U.toast('担当者を削除しました。', 'success');
  }

  WBS.members = { render };
})(window);
