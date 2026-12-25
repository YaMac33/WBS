/* 起動処理・画面切り替え・ヘッダー */
(function (global) {
  'use strict';
  const WBS = global.WBS;
  const { model: M, utils: U, store } = WBS;
  const { esc, icon, $, $$ } = U;

  const VIEWS = {
    dashboard: { label: 'ダッシュボード', icon: 'dashboard', render: WBS.dashboard.render },
    wbs: { label: 'WBS一覧', icon: 'list', render: WBS.wbs.render },
    gantt: { label: 'ガントチャート', icon: 'gantt', render: WBS.gantt.render },
    members: { label: '担当者管理', icon: 'members', render: WBS.members.render },
    analytics: { label: '工数・進捗分析', icon: 'chart', render: WBS.analytics.render },
    settings: { label: 'データ管理・設定', icon: 'settings', render: WBS.settings.render, always: true },
  };
  let view = null;
  let renderedDay = U.today();
  let persistRequested = false;

  WBS.isBusy = () => WBS.wbs.isEditing() || WBS.gantt.isDragging() || !!$('dialog[open]');

  function renderHeader() {
    const project = store.current();
    const select = $('#project-select');
    select.innerHTML = store.all().map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('') || '<option value="">プロジェクトなし</option>';
    select.value = project ? project.id : '';
    select.title = project ? project.name : '';
    $('#updated-at').textContent = project ? `最終更新 ${U.formatDateTime(project.updatedAt)}` : '';
    $('#export').disabled = !project;
    $('#undo').disabled = !store.canUndo();
    $('#redo').disabled = !store.canRedo();
    document.title = project ? `${project.name} - WBS Manager` : 'WBS Manager';
  }
  function renderStatus() {
    const { state, message } = store.status;
    const node = $('#save-status');
    const labels = { saved: '保存済み', saving: '保存中…', error: '保存エラー', conflict: '競合あり' };
    node.className = `save-status ${state}`;
    node.innerHTML = `<i></i><span>${labels[state]}</span>`;
    node.title = message;
    const banner = $('#banner');
    banner.hidden = state === 'saved' || state === 'saving';
    if (state === 'error') banner.innerHTML = `<span><b>保存できていません。</b>${esc(message)} この画面を閉じる前に、JSONで書き出してください。</span><button type="button" class="btn small" data-banner="retry">もう一度保存</button><button type="button" class="btn small" data-banner="export">JSONで書き出す</button>`;
    if (state === 'conflict') banner.innerHTML = `<span><b>別のタブで同じプロジェクトが更新されています。</b>上書きを防ぐため、この画面の変更はまだ保存していません。</span><button type="button" class="btn small" data-banner="copy">この画面の内容を別プロジェクトとして保存</button><button type="button" class="btn small" data-banner="reload">破棄して最新を読み込む</button>`;
  }
  function renderView() {
    const name = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'dashboard';
    const main = $('#main');
    if (view !== name) { main.replaceChildren(); main.scrollTop = 0; view = name; }
    WBS.charts.hideTip();
    U.closeMenu();
    renderedDay = U.today();
    main.className = `view-${name}`;
    $$('#nav a').forEach((a) => { if (a.dataset.view === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    if (!store.current() && !VIEWS[name].always) {
      main.innerHTML = `<div class="table-empty"><h1>プロジェクトがありません</h1><p>新しく作成するか、JSONやExcelの表を読み込んで始めてください。</p><button type="button" class="btn primary" data-start="new">新規プロジェクト</button><button type="button" class="btn" data-start="import">JSONを読み込む</button><button type="button" class="btn" data-start="table">Excelの表を取り込む</button><button type="button" class="btn" data-start="sample">サンプルを追加</button></div>`;
      $$('[data-start]', main).forEach((b) => b.addEventListener('click', () => WBS.settings.guard({ new: () => WBS.settings.projectDialog(), import: WBS.io.importJson, table: WBS.io.importTable, sample: WBS.settings.addSample }[b.dataset.start])));
      return;
    }
    VIEWS[name].render(main);
  }
  function renderAll() { renderHeader(); renderView(); }

  /** 空き容量不足時にブラウザがデータを消さないよう、最初の編集時に保護を求める */
  function requestPersistence() {
    if (persistRequested || !navigator.storage || !navigator.storage.persist) return;
    persistRequested = true;
    navigator.storage.persist().catch((error) => console.warn(error));
  }

  function bind() {
    $('#nav').innerHTML = Object.entries(VIEWS).map(([k, v]) => `<a href="#${k}" data-view="${k}" title="${v.label}">${icon(v.icon)}<span>${v.label}</span></a>`).join('');
    $$('[data-icon]').forEach((n) => n.insertAdjacentHTML('afterbegin', icon(n.dataset.icon)));
    $('#project-select').addEventListener('change', (event) => store.select(event.target.value));
    $('#project-edit').addEventListener('click', () => WBS.settings.projectDialog(store.current() ? store.current().id : undefined));
    $('#export').addEventListener('click', WBS.io.exportCurrent);
    $('#import').addEventListener('click', () => WBS.settings.guard(WBS.io.importJson));
    $('#undo').addEventListener('click', () => store.undo());
    $('#redo').addEventListener('click', () => store.redo());
    const toggleMenu = (open) => { document.body.classList.toggle('nav-open', open); $('#menu').setAttribute('aria-expanded', open); };
    $('#menu').addEventListener('click', () => toggleMenu(!document.body.classList.contains('nav-open')));
    $('#scrim').addEventListener('click', () => toggleMenu(false));
    $('#nav').addEventListener('click', () => toggleMenu(false));
    $('#banner').addEventListener('click', (event) => {
      const b = event.target.closest('[data-banner]');
      if (b) WBS.settings.guard({ retry: store.retrySave, export: WBS.io.exportCurrent, copy: () => store.resolveConflict('copy'), reload: () => store.resolveConflict('reload') }[b.dataset.banner]);
    });
    document.addEventListener('keydown', (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || $('dialog[open]') || event.target.matches('input, textarea, select')) return;
      const key = event.key.toLowerCase();
      if (key === 'z') { event.preventDefault(); if (event.shiftKey) store.redo(); else store.undo(); } else if (key === 'y') { event.preventDefault(); store.redo(); } else if (key === 's') {
        event.preventDefault();
        U.toast(store.hasUnsaved() ? store.status.message || '保存中です。' : '変更は自動で保存されています。');
      }
    });
    global.addEventListener('hashchange', () => { WBS.wbs.commitEdit(); renderView(); });
    let timer;
    let width = innerWidth;
    global.addEventListener('resize', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (innerWidth !== width && !WBS.isBusy() && view !== 'settings') renderView(); width = innerWidth; }, 200);
    });
    // 日付が変わったら遅延判定などを更新する
    const refreshDay = () => { if (renderedDay !== U.today() && !WBS.isBusy()) renderAll(); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshDay(); else WBS.wbs.commitEdit(); });
    setInterval(refreshDay, 60000);
    global.addEventListener('beforeunload', (event) => {
      WBS.wbs.commitEdit();
      if (store.hasUnsaved()) { event.preventDefault(); event.returnValue = ''; }
    });
  }

  async function start() {
    bind();
    try { await store.init(); } catch (error) {
      console.error(error);
      $('#main').innerHTML = `<div class="table-empty"><h1>データを読み込めませんでした</h1><p>${esc(error.message || error)}</p><p>プライベートブラウズを解除するか、ほかのタブを閉じてから再読み込みしてください。保存済みのデータは変更していません。</p><button type="button" class="btn primary" onclick="location.reload()">再読み込み</button></div>`;
      $('#save-status').className = 'save-status error';
      $('#save-status').textContent = '利用不可';
      ['#export', '#import', '#undo', '#redo', '#project-select', '#project-edit'].forEach((s) => { $(s).disabled = true; });
      $('#nav').replaceChildren();
      return;
    }
    store.on('change', renderAll);
    store.on('change', requestPersistence);
    store.on('status', () => { renderStatus(); renderHeader(); });
    renderStatus();
    renderAll();
  }
  start();
})(window);
