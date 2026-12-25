/* JSONエクスポート・インポート、Excel/CSVの取り込み */
(function (global) {
  'use strict';
  const WBS = global.WBS;
  const { model: M, utils: U, store } = WBS;
  const { esc, $, $$, UserError } = U;
  const MAX_FILE_SIZE = 100 * 1024 * 1024;

  /* ---------- エクスポート ---------- */
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function exportProjects(projects, name) {
    const fileName = M.exportFileName(name);
    download(fileName, JSON.stringify(M.buildExport(projects), null, 2));
    U.toast(`「${fileName}」を書き出しました。`, 'success');
  }
  const exportCurrent = () => store.current() && exportProjects([store.current()], store.current().name);
  const exportAll = () => store.all().length && exportProjects(store.all(), '全プロジェクト');

  /* ---------- インポート ---------- */
  function chooseFile(accept) {
    return new Promise((resolve) => {
      const input = U.el(`<input type="file" accept="${accept}" hidden id="file-input">`);
      const old = $('#file-input');
      if (old) old.remove();
      document.body.append(input);
      input.addEventListener('change', () => { resolve(input.files[0] || null); input.remove(); });
      input.addEventListener('cancel', () => { resolve(null); input.remove(); });
      input.click();
    });
  }
  /** UTF-8として読めない場合だけ Shift_JIS とみなす（Excelが出力するCSV向け） */
  async function readText(file, allowSjis) {
    if (file.size > MAX_FILE_SIZE) throw new UserError('ファイルが大きすぎます（上限100MB）。');
    const bytes = await file.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) {
      if (allowSjis) return new TextDecoder('shift_jis').decode(bytes);
      throw new UserError('文字コードがUTF-8ではないため読み取れません。');
    }
  }
  function showErrors(fileName, errors) {
    return U.openDialog({
      title: 'インポートできません',
      body: `<p>「${esc(fileName)}」に問題があります。現在のデータは変更していません。</p><ul class="error-list">${errors.slice(0, 50).map((e) => `<li>${esc(e)}</li>`).join('')}</ul>${errors.length > 50 ? `<p>ほか${errors.length - 50}件</p>` : ''}`,
      actions: [{ id: 'close', label: '閉じる', kind: 'primary' }],
    });
  }
  async function importJson() {
    const file = await chooseFile('.json,application/json');
    if (file) await importFile(file);
  }
  async function importFile(file) {
    let parsed;
    try { parsed = M.parseImport(await readText(file)); } catch (error) {
      if (!(error instanceof UserError)) console.error(error);
      return showErrors(file.name, [error.message]);
    }
    if (parsed.errors.length) return showErrors(file.name, parsed.errors);

    const { projects, exportedAt } = parsed.data;
    const current = store.current();
    const result = await U.openDialog({
      title: 'JSONインポートの確認',
      body: `<dl class="facts"><dt>ファイル</dt><dd>${esc(file.name)}</dd><dt>書き出し日時</dt><dd>${esc(U.formatDateTime(exportedAt) || '不明')}</dd></dl>
        <div class="table-scroll"><table class="data"><thead><tr><th>プロジェクト</th><th class="num">タスク</th><th class="num">担当者</th><th class="num">進捗履歴</th><th>基準計画</th></tr></thead><tbody>${projects.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.tasks.length}行</td><td class="num">${p.members.length}名</td><td class="num">${p.progressHistory.length}件</td><td>${p.baseline ? 'あり' : 'なし'}</td></tr>`).join('')}</tbody></table></div>
        ${parsed.warnings.length ? `<ul class="warning-list">${parsed.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
        <fieldset class="choices"><legend>インポート方法</legend>
          <label><input type="radio" name="mode" value="add" checked><span><b>新規プロジェクトとして追加</b>既存のプロジェクトはそのまま残ります。${projects.length > 1 ? `${projects.length}件すべてを追加します。` : ''}</span></label>
          <label class="${current ? '' : 'disabled'}"><input type="radio" name="mode" value="replace" ${current ? '' : 'disabled'}><span><b>全件置換</b>${current ? `現在の「${esc(current.name)}」（${current.tasks.length}行）を、JSONの内容に置き換えます。置換前の内容は「データ管理・設定」に自動でバックアップします。` : '置き換えるプロジェクトがありません。'}</span></label>
          ${projects.length > 1 && current ? `<label class="sub">置換に使うプロジェクト<select name="source">${projects.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('')}</select></label>` : ''}
        </fieldset>`,
      actions: [{ id: 'cancel', label: 'キャンセル', cancel: true }, { id: 'ok', label: 'インポートする', kind: 'primary', validate: async (dlg) => {
        const form = new FormData($('form', dlg));
        try {
          if (form.get('mode') === 'replace') await store.replaceCurrent(projects[Number(form.get('source') || 0)]);
          else await store.create(projects);
        } catch (error) {
          console.error(error);
          throw new UserError(`インポートに失敗しました。既存のデータは変更していません。（${error.message}）`);
        }
        return { mode: form.get('mode') };
      } }],
    });
    if (result) U.toast(result.value.mode === 'replace' ? 'プロジェクトを置き換えました。' : `${projects.length}件のプロジェクトを追加しました。`, 'success');
    return undefined;
  }

  /* ---------- Excel / CSV ---------- */
  async function importTable() {
    const current = store.current();
    let parsed = null;
    let sourceText = '';
    const step1 = await U.openDialog({
      title: 'Excelの表を取り込む', size: 'large',
      body: `<p>Excelで<b>見出し行を含めて</b>表をコピーし、下の欄に貼り付けてください。CSVファイルも選べます。</p>
        <p class="card-note">対応する見出し：WBS ID、大分類、中分類、タスク、担当者、開始予定日、終了予定日、想定工数、開始日、終了日、進捗率、ステータス、優先度、実績工数、残工数、備考</p>
        <textarea id="paste-area" rows="10" autofocus aria-label="Excelの表" placeholder="大分類&#9;中分類&#9;タスク&#9;担当者&#9;開始予定日&#9;終了予定日&#9;想定工数" spellcheck="false"></textarea>
        <p><button type="button" class="btn small" id="choose-csv">CSVファイルを選ぶ</button></p>`,
      onOpen: (dlg) => $('#choose-csv', dlg).addEventListener('click', async () => {
        const file = await chooseFile('.csv,.tsv,.txt,text/csv');
        if (!file) return;
        try { $('#paste-area', dlg).value = await readText(file, true); } catch (error) { U.toast(error.message, 'error'); }
      }),
      actions: [{ id: 'cancel', label: 'キャンセル', cancel: true }, { id: 'next', label: '内容を確認', kind: 'primary', validate: (dlg) => {
        sourceText = $('#paste-area', dlg).value;
        if (!sourceText.trim()) throw new UserError('表を貼り付けてください。');
        parsed = M.parseTable(sourceText);
        return true;
      } }],
    });
    if (!step1) return;
    const { project, warnings } = parsed;
    const preview = M.calc(project).list;
    const result = await U.openDialog({
      title: '取り込み内容の確認', size: 'large',
      body: `<p><b>${preview.length}行</b>（うち作業 ${M.calc(project).leaves.length}件）、担当者 <b>${project.members.length}名</b>を取り込みます。</p>
        ${warnings.length ? `<details class="warnings" open><summary>確認が必要な点 ${warnings.length}件</summary><ul class="warning-list">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
        <div class="table-scroll preview"><table class="data"><thead><tr><th>WBS ID</th><th>名称</th><th>担当者</th><th>開始予定日</th><th>終了予定日</th><th class="num">想定工数</th><th class="num">進捗率</th><th>ステータス</th></tr></thead><tbody>${preview.slice(0, 100).map((r) => `<tr><td>${esc(r.wbsId)}</td><td><span class="indent-${r.depth}">${esc(r.name)}</span></td><td>${esc((project.members.find((m) => m.id === r.assigneeId) || {}).name || '')}</td><td>${U.formatDate(r.plannedStartDate)}</td><td>${U.formatDate(r.plannedEndDate)}</td><td class="num">${U.formatEffort(r.estimatedEffort)}</td><td class="num">${U.formatPercent(r.progress)}</td><td>${M.STATUS[r.status]}</td></tr>`).join('')}</tbody></table></div>${preview.length > 100 ? `<p class="card-note">先頭の100行を表示しています。</p>` : ''}
        <fieldset class="choices"><legend>取り込み先</legend>
          <label><input type="radio" name="mode" value="new" checked><span><b>新規プロジェクト</b><input name="projectName" value="取り込んだWBS" aria-label="新しいプロジェクト名" maxlength="200"></span></label>
          <label class="${current ? '' : 'disabled'}"><input type="radio" name="mode" value="append" ${current ? '' : 'disabled'}><span><b>現在のプロジェクトの末尾に追加</b>${current ? esc(current.name) : ''}</span></label></fieldset>`,
      actions: [{ id: 'cancel', label: 'キャンセル', cancel: true }, { id: 'ok', label: '取り込む', kind: 'primary', validate: async (dlg) => {
        const form = new FormData($('form', dlg));
        if (form.get('mode') === 'append') {
          store.commit((p) => {
            const { project: more } = M.parseTable(sourceText, p.members);
            p.members = more.members;
            p.tasks.push(...more.tasks);
            p.progressHistory.push(...more.progressHistory);
          });
        } else {
          project.name = String(form.get('projectName')).trim();
          if (!project.name) throw new UserError('プロジェクト名を入力してください。');
          await store.create(project);
        }
        return true;
      } }],
    });
    if (!result) return;
    U.toast(`${preview.length}行を取り込みました。`, 'success');
    location.hash = '#wbs';
  }

  WBS.io = { exportCurrent, exportAll, exportProjects, importJson, importFile, importTable };
})(window);
