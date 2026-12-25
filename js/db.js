/* IndexedDB への保存・読み込み
 * - projects: プロジェクト1件＝1レコード。rev（更新番号）で他タブとの競合を検知する
 * - backups : インポートや削除の前に自動保存する控え
 * - meta    : 選択中プロジェクトなどの画面状態
 */
(function (global) {
  'use strict';
  const WBS = (global.WBS = global.WBS || {});
  const DB_NAME = 'wbs-manager';
  const DB_VERSION = 1;
  let database = null;

  class ConflictError extends Error {
    constructor() { super('別のタブ（ウィンドウ）で同じプロジェクトが更新されています。'); }
  }

  function open() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) return reject(new Error('このブラウザではIndexedDBを利用できません。'));
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('backups')) db.createObjectStore('backups', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      request.onsuccess = () => {
        database = request.result;
        database.onversionchange = () => { database.close(); database = null; };
        database.onclose = () => { database = null; };
        resolve();
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('別のタブが古いデータベースを使用中です。他のタブを閉じて再読み込みしてください。'));
    });
  }

  /** トランザクションの完了（oncomplete）まで待ってから成功とみなす */
  async function transaction(stores, mode, work) {
    if (!database) await open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(stores, mode);
      let result;
      let failure = null;
      const abort = (error) => { failure = error; try { tx.abort(); } catch (e) { /* 既に終了している */ } };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure || tx.error || new Error('保存処理が中断されました。'));
      tx.onerror = () => {};
      try { work(tx, (value) => { result = value; }, abort); } catch (error) { abort(error); }
    });
  }
  const getAll = (store) => transaction([store], 'readonly', (tx, done) => {
    const r = tx.objectStore(store).getAll();
    r.onsuccess = () => done(r.result);
  });
  const get = (store, key) => transaction([store], 'readonly', (tx, done) => {
    const r = tx.objectStore(store).get(key);
    r.onsuccess = () => done(r.result);
  });

  /**
   * 複数の変更を1トランザクションで反映する（途中で失敗すればすべて取り消される）。
   * puts: [{project, rev}] … rev は読み込み時点の更新番号。新規は 0。
   * 戻り値: Map(id → 新しい rev)
   */
  function write({ puts = [], deletes = [], backups = [] }) {
    return transaction(['projects', 'backups'], 'readwrite', (tx, done, abort) => {
      const projects = tx.objectStore('projects');
      const revs = new Map();
      done(revs);
      backups.forEach((b) => tx.objectStore('backups').put(b));
      puts.forEach(({ project, rev }) => {
        const request = projects.get(project.id);
        request.onsuccess = () => {
          const current = request.result ? request.result.rev || 0 : 0;
          if (current !== rev) return abort(new ConflictError());
          try { projects.put({ ...project, rev: rev + 1 }); } catch (error) { return abort(error); }
          revs.set(project.id, rev + 1);
        };
      });
      deletes.forEach((id) => projects.delete(id));
    });
  }

  WBS.db = {
    ConflictError, open, write,
    loadProjects: () => getAll('projects'),
    loadProject: (id) => get('projects', id),
    loadBackups: () => getAll('backups'),
    deleteBackup: (id) => transaction(['backups'], 'readwrite', (tx) => { tx.objectStore('backups').delete(id); }),
    getMeta: async (key) => { const r = await get('meta', key); return r ? r.value : undefined; },
    setMeta: (key, value) => transaction(['meta'], 'readwrite', (tx) => { tx.objectStore('meta').put({ key, value }); }),
  };
})(typeof window !== 'undefined' ? window : globalThis);
