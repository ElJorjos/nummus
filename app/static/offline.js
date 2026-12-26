/* Trabajo sin conexión.
 *
 * Dos cosas: guarda la última respuesta de las pantallas que se consultan seguido, para poder
 * abrir la app sin señal, y pone en una cola los movimientos que anotes mientras tanto.
 * Al volver la conexión la cola se envía sola. Cada movimiento lleva un id propio del
 * dispositivo (client_id), así que reenviarlo nunca duplica.
 *
 * Lo que NO hace sin conexión: importar extractos, editar o borrar, transferencias, ajustes.
 */
(() => {
  'use strict';
  const DB_NAME = 'nummus';
  const DB_VER = 1;
  /* Respuestas que vale la pena recordar (prefijo de la ruta). */
  const CACHEABLE = ['/auth/state', '/accounts', '/categories', '/shortcuts', '/summary', '/transactions?', '/budgets', '/savings', '/me'];

  let dbp = null;
  function idb() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VER); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('cache')) d.createObjectStore('cache');
        if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { keyPath: 'client_id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e) => { dbp = null; throw e; });
    return dbp;
  }

  function tx(store, mode, fn) {
    return idb().then((d) => new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    }));
  }

  const cacheable = (path) => CACHEABLE.some((p) => path === p || path.startsWith(p));
  const quiet = (p) => p.catch(() => null);  // sin IndexedDB (modo privado), la app sigue funcionando online

  const store = {
    get: (k) => quiet(tx('cache', 'readonly', (s) => s.get(k))),
    put: (k, v) => quiet(tx('cache', 'readwrite', (s) => s.put(v, k))),
    clear: () => quiet(tx('cache', 'readwrite', (s) => s.clear())),
    all: () => quiet(tx('outbox', 'readonly', (s) => s.getAll())).then((x) => x || []),
    add: (v) => quiet(tx('outbox', 'readwrite', (s) => s.put(v))),
    del: (k) => quiet(tx('outbox', 'readwrite', (s) => s.delete(k))),
  };

  let pending = [];      // movimientos anotados sin conexión, todavía sin enviar
  let offline = false;   // la última petición falló por falta de red
  let ultima = 0;        // cuándo contestó el servidor por última vez con datos
  const listeners = [];
  const emit = () => listeners.forEach((f) => { try { f(); } catch { /* nada */ } });
  const newId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  async function load() {
    ultima = (await store.get('_ultima')) || 0;
    pending = await store.all();
    pending.sort((a, b) => a.at - b.at);
    emit();
  }

  /** Un movimiento anotado sin conexión: se guarda y se muestra como «por enviar». */
  async function queue(body) {
    const id = body.client_id || newId();
    const item = { client_id: id, at: Date.now(), body: { ...body, client_id: id } };
    await store.add(item);
    pending.push(item);
    emit();
    return { id: 'pendiente:' + item.client_id, pending: true };
  }

  /** Envía lo que esté en la cola. Devuelve cuántos se enviaron. */
  async function flush(send) {
    if (!pending.length) return 0;
    let done = 0;
    for (const item of [...pending]) {
      try {
        await send('/transactions', { method: 'POST', body: item.body, noQueue: true });
      } catch (e) {
        if (e && e.offline) break;      // sigue sin red: se reintenta después
        // El servidor lo rechazó (cuenta borrada, datos inválidos…): no sirve reintentar siempre.
        item.error = String(e && e.message || e);
        await store.add(item);
        pending = pending.map((x) => (x.client_id === item.client_id ? item : x));
        emit();
        continue;
      }
      await store.del(item.client_id);
      pending = pending.filter((x) => x.client_id !== item.client_id);
      done += 1;
      emit();
    }
    return done;
  }

  async function drop(clientId) {
    await store.del(clientId);
    pending = pending.filter((x) => x.client_id !== clientId);
    emit();
  }

  /* ---------- lo pendiente se mezcla en lo que se muestra, para que se vea ---------- */

  const asRow = (it, accounts, cats) => {
    const b = it.body;
    const acc = (accounts || []).find((a) => a.id === b.account_id);
    const cat = (cats || []).find((c) => c.id === b.category_id);
    return {
      id: 'p:' + it.client_id, client_id: it.client_id, date: b.date, amount: b.amount,
      description: b.description, note: b.note || '', account_id: b.account_id,
      account_name: acc ? acc.name : '', category_id: b.category_id || null,
      category_name: cat ? cat.name : null, category_color: cat ? cat.color : null,
      category_icon: cat ? cat.icon : null, source: 'manual', shared: false,
      transfer_id: null, pending: true,
    };
  };

  /** Mezcla los pendientes en una respuesta guardada, para que la pantalla no se vea incompleta. */
  function merge(path, data, meta) {
    if (!pending.length || !data) return data;
    const mine = pending.filter((x) => !x.error);
    if (!mine.length) return data;
    if (path.startsWith('/transactions?')) {
      const month = new URLSearchParams(path.split('?')[1]).get('month');
      const rows = mine.filter((x) => !month || x.body.date.startsWith(month)).map((x) => asRow(x, meta.accounts, meta.cats));
      const out = { ...data, items: [...rows, ...(data.items || [])] };
      out.total = (data.total || 0) + rows.length;
      out.income = (data.income || 0) + rows.reduce((t, r) => t + Math.max(r.amount, 0), 0);
      out.expense = (data.expense || 0) + rows.reduce((t, r) => t - Math.min(r.amount, 0), 0);
      return out;
    }
    if (path.startsWith('/summary')) {
      const month = new URLSearchParams(path.split('?')[1]).get('month');
      const mes = mine.filter((x) => !month || x.body.date.startsWith(month));
      const out = { ...data };
      out.income = (data.income || 0) + mes.reduce((t, x) => t + Math.max(x.body.amount, 0), 0);
      out.expense = (data.expense || 0) + mes.reduce((t, x) => t - Math.min(x.body.amount, 0), 0);
      out.net = out.income - out.expense;
      out.accounts = (data.accounts || []).map((a) => ({
        ...a,
        balance: a.balance + mine.filter((x) => x.body.account_id === a.id).reduce((t, x) => t + x.body.amount, 0),
      }));
      return out;
    }
    return data;
  }

  window.OFF = {
    load,
    newId,
    queue,
    flush,
    drop,
    merge,
    cacheable,
    get: store.get,
    put: (k, v) => { ultima = Date.now(); store.put('_ultima', ultima); return store.put(k, v); },
    ultima: () => ultima,
    clearCache: store.clear,
    pending: () => pending,
    count: () => pending.filter((x) => !x.error).length,
    failed: () => pending.filter((x) => x.error),
    isOffline: () => offline,
    setOffline: (v) => { if (offline !== v) { offline = v; emit(); } },
    onChange: (f) => listeners.push(f),
  };
})();
