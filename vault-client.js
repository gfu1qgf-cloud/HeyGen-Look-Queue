const privateVault = (() => {
  const CHUNK = 256 * 1024;
  const legacy = [['hg-photo-queue-local', ['photos']], ['sol-heygen-draft-fill', ['drafts', 'bindings']]];
  let initialized;

  async function call(op, args = {}) {
    const reply = await chrome.runtime.sendMessage({tool: 'private-vault', op, ...args});
    if (!reply || reply.error) throw new Error(reply?.error || '无法连接扩展私有存储。');
    return reply.value;
  }

  const photoMeta = ({file, ...row}) => ({...row, file: {
    name: file.name, size: file.size, type: file.type, lastModified: file.lastModified,
  }});
  const encode = bytes => bytes.toBase64 ? bytes.toBase64() : btoa(Array.from(bytes, c => String.fromCharCode(c)).join(''));
  const decode = data => Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), c => c.charCodeAt(0));
  const hex = bytes => Array.from(new Uint8Array(bytes), v => v.toString(16).padStart(2, '0')).join('');
  const sha = async bytes => hex(await crypto.subtle.digest('SHA-256', bytes));
  const stable = value => JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
  });
  async function fileHash(file) {
    const hashes = [];
    for (let start = 0; start < file.size; start += CHUNK) hashes.push(await sha(await file.slice(start, start + CHUNK).arrayBuffer()));
    return sha(new TextEncoder().encode(hashes.join('')));
  }

  async function writeFile(row, migration = false) {
    const upload = crypto.randomUUID();
    const fields = {store: 'photos', group: row.group, upload, migration};
    try {
      for (let offset = 0, index = 0; offset < row.file.size; offset += CHUNK, index++) {
        const bytes = new Uint8Array(await row.file.slice(offset, offset + CHUNK).arrayBuffer());
        await call('chunk', {...fields, index, data: encode(bytes)});
      }
      await call('commit-file', {...fields, row: photoMeta(row)});
    } catch (error) {
      await call('cancel-file', fields).catch(() => {});
      throw error;
    }
  }

  function openLegacy(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onupgradeneeded = () => request.transaction.abort();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  const legacyKey = (store, row) => store === 'photos' ? row.id : store === 'drafts' ? row.key : row.page;

  function legacyTx(db, store, mode, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const out = {};
      tx.oncomplete = () => resolve(out.value);
      tx.onabort = () => reject(tx.error || new Error('旧数据在迁移期间已变化，保留旧副本。'));
      try { action(tx.objectStore(store), tx, out); } catch { tx.abort(); }
    });
  }

  function compareAndRemove(db, store, row, hash) {
    const key = legacyKey(store, row);
    return legacyTx(db, store, 'readwrite', (collection, tx) => {
      const read = collection.get(key);
      read.onsuccess = () => {
        const current = read.result;
        if (!current) return;
        if (store !== 'photos') {
          if (stable(current) !== stable(row)) return tx.abort();
          collection.delete(key);
          return;
        }
        if (stable(photoMeta(current)) !== stable(photoMeta(row))) return tx.abort();
        let verified, failed = false;
        void fileHash(current.file).then(value => { verified = value; }, () => { failed = true; });
        // Keep the transaction active while checking the same record that will be removed.
        const check = () => {
          if (failed) return tx.abort();
          if (verified !== undefined) {
            if (verified !== hash) return tx.abort();
            collection.delete(key);
            return;
          }
          collection.getKey(key).onsuccess = check;
        };
        check();
      };
    });
  }

  async function migrate() {
    if (await call('migration-status')) return;
    const existing = new Set((await indexedDB.databases()).map(item => item.name));
    for (const [name, stores] of legacy) {
      if (!existing.has(name)) continue;
      const connection = await openLegacy(name);
      try {
        for (const store of stores) {
          if (!connection.objectStoreNames.contains(store)) throw new Error('旧数据库结构不同，已保留。');
          const keys = await legacyTx(connection, store, 'readonly', (collection, _tx, out) => {
            const request = collection.getAllKeys();
            request.onsuccess = () => { out.value = request.result; };
          });
          for (const key of keys) {
            const row = await legacyTx(connection, store, 'readonly', (collection, _tx, out) => {
              const request = collection.get(key);
              request.onsuccess = () => { out.value = request.result; };
            });
            if (!row) continue;
            let hash;
            if (store === 'photos') {
              if (!(row.file instanceof File)) throw new Error('旧照片记录格式不同，已保留。');
              hash = await fileHash(row.file);
              await writeFile(row, true);
              const verified = await call('verify', {store, group: row.group, key: row.id, migration: true});
              if (verified.hash !== hash || stable(verified.row) !== stable(photoMeta(row))) {
                throw new Error('私有存储中的照片与旧记录不同，旧照片已保留。');
              }
            } else {
              await call('import', {store, row, migration: true});
              const verified = await call('get', {store, key, migration: true});
              if (stable(verified) !== stable(row)) throw new Error('私有存储中的记录与旧记录不同，旧数据已保留。');
            }
            await compareAndRemove(connection, store, row, hash);
          }
        }
      } finally { connection.close(); }
    }
    await call('migration-done');
  }

  function ready() {
    if (!initialized) initialized = navigator.locks.request('sol-heygen-private-migration', migrate)
      .catch(error => { initialized = undefined; throw error; });
    return initialized;
  }

  async function request(op, args) {
    await ready();
    return call(op, args);
  }

  return {
    request,
    async addPhoto(row) { await ready(); await writeFile(row); },
    async readPhoto(row) {
      const parts = [];
      for (let index = 0; index < Math.ceil(row.file.size / CHUNK); index++) {
        const data = await request('read-file', {store: 'photos', group: row.group, key: row.id, index});
        parts.push(decode(data));
      }
      const file = new File(parts, row.file.name, row.file);
      if (file.size !== row.file.size) throw new Error('无法完整读取原图。');
      return file;
    },
  };
})();
