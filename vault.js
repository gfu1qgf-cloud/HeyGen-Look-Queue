(() => {
  const ORIGIN = 'https://app.heygen.com';
  const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const GROUP = /^\/avatar\/my-avatars\/[\w-]{1,128}$/;
  const CHUNK = 256 * 1024;
  const incognito = chrome.extension?.inIncognitoContext === true;
  const stores = ['photos', 'drafts', 'bindings'];
  let opening;

  function db() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(incognito ? 'sol-heygen-private-incognito' : 'sol-heygen-private', 1);
      request.onupgradeneeded = () => {
        const data = request.result;
        data.createObjectStore('photos', {keyPath: 'id'}).createIndex('byGroup', 'group');
        data.createObjectStore('drafts', {keyPath: 'key'});
        data.createObjectStore('bindings', {keyPath: 'page'});
        data.createObjectStore('pieces');
        data.createObjectStore('meta');
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const connection = request.result;
        const tx = connection.transaction('pieces', 'readwrite');
        const cutoff = Date.now() - 86400000;
        const scan = tx.objectStore('pieces').openCursor();
        scan.onsuccess = () => {
          const cursor = scan.result;
          if (!cursor) return;
          if (cursor.value.savedAt < cutoff || !cursor.value.bytes) cursor.delete();
          cursor.continue();
        };
        tx.oncomplete = tx.onabort = () => resolve(connection);
      };
    }).catch(error => { opening = undefined; throw error; });
    return opening;
  }

  async function transact(names, mode, action) {
    const connection = await db();
    return new Promise((resolve, reject) => {
      const tx = connection.transaction(names, mode, mode === 'readwrite' ? {durability: 'strict'} : {});
      const result = {};
      tx.oncomplete = () => resolve(result.value);
      tx.onabort = () => reject(tx.error || new Error('扩展存储写入中断。'));
      try { action(tx, result); } catch { tx.abort(); }
    });
  }

  const metadata = file => ({name: file.name, size: file.size, type: file.type, lastModified: file.lastModified});
  const photoMeta = row => ({...row, file: metadata(row.file)});
  const hex = bytes => Array.from(new Uint8Array(bytes), v => v.toString(16).padStart(2, '0')).join('');
  async function digest(file) {
    const hashes = [];
    for (let start = 0; start < file.size; start += CHUNK) {
      hashes.push(hex(await crypto.subtle.digest('SHA-256', await file.slice(start, start + CHUNK).arrayBuffer())));
    }
    return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(hashes.join(''))));
  }

  function rowKey(store, row) {
    if (store === 'photos') {
      if (typeof row?.id !== 'string' || !UUID.test(row.id) || typeof row.group !== 'string' ||
          !GROUP.test(row.group) || !Number.isFinite(row.order)) throw new Error('照片记录格式无效。');
      return row.id;
    }
    if (store === 'drafts' && typeof row?.key === 'string' && /^look:[\w-]{1,128}:[\w-]{1,128}$/.test(row.key)) return row.key;
    if (store === 'bindings' && typeof row?.page === 'string' && row.page.length > 0 && row.page.length <= 256) return row.page;
    throw new Error('扩展记录格式无效。');
  }

  function requireGroup(value) {
    if (typeof value !== 'string' || !GROUP.test(value)) throw new Error('形象无效。');
  }

  async function operate(message, sender) {
    const {op, store, key, group, row, upload, index, data, migration} = message;
    if (migration === true) {
      const pending = await transact('meta', 'readonly', (tx, out) => {
        const request = tx.objectStore('meta').get('migrated');
        request.onsuccess = () => { out.value = request.result !== true; };
      });
      if (!pending) throw new Error('旧数据迁移已完成。');
    }
    if (op === 'migration-status' || op === 'migration-done') {
      return transact('meta', op === 'migration-status' ? 'readonly' : 'readwrite', (tx, out) => {
        const meta = tx.objectStore('meta');
        if (op === 'migration-done') { meta.put(true, 'migrated'); return; }
        const request = meta.get('migrated');
        request.onsuccess = () => { out.value = request.result === true; };
      });
    }
    if (!stores.includes(store)) throw new Error('存储范围无效。');
    if (store === 'photos' && migration !== true) {
      requireGroup(group);
      if (new URL(sender.url).pathname.replace(/\/$/, '') !== group) throw new Error('当前形象已切换。');
    }
    if (op === 'list' || op === 'get') {
      if (store === 'photos' && op !== 'list') throw new Error('照片需按形象读取。');
      return transact(store, 'readonly', (tx, out) => {
        const collection = tx.objectStore(store);
        const request = op === 'get' ? collection.get(key) :
          store === 'photos' ? collection.index('byGroup').getAll(group) : collection.getAll();
        request.onsuccess = () => { out.value = store === 'photos' ? request.result.map(photoMeta) : request.result; };
      });
    }
    if (op === 'put-many' && store !== 'photos' && Array.isArray(message.rows)) {
      for (const item of message.rows) rowKey(store, item);
      return transact(store, 'readwrite', tx => {
        const collection = tx.objectStore(store);
        for (const item of message.rows) collection.put(item);
      });
    }
    if (op === 'import' && store !== 'photos' && migration === true) {
      const id = rowKey(store, row);
      return transact(store, 'readwrite', (tx, out) => {
        const collection = tx.objectStore(store);
        const read = collection.get(id);
        read.onsuccess = () => {
          const result = read.result;
          if (result === undefined) collection.add(row);
          out.value = result ?? row;
        };
      });
    }
    if (store !== 'photos') throw new Error('不支持该操作。');
    if (op === 'clear') {
      return transact('photos', 'readwrite', (tx, out) => {
        const photos = tx.objectStore('photos');
        const request = photos.index('byGroup').getAllKeys(group);
        request.onsuccess = () => {
          for (const id of request.result) photos.delete(id);
          out.value = request.result.length;
        };
      });
    }
    if (op === 'patch') {
      const id = rowKey(store, row);
      return transact('photos', 'readwrite', tx => {
        const photos = tx.objectStore('photos');
        const read = photos.get(id);
        read.onsuccess = () => {
          if (!read.result || read.result.group !== group || row.group !== group) return tx.abort();
          photos.put({...row, file: read.result.file});
        };
      });
    }
    if (op === 'read-file' || op === 'verify') {
      if (typeof key !== 'string' || !UUID.test(key)) throw new Error('照片编号无效。');
      const stored = await transact('photos', 'readonly', (tx, out) => {
        const read = tx.objectStore('photos').get(key);
        read.onsuccess = () => { out.value = read.result; };
      });
      if (!stored || stored.group !== group) throw new Error('照片已移除或不属于当前形象。');
      if (op === 'verify' && migration === true) return {row: photoMeta(stored), hash: await digest(stored.file)};
      if (op !== 'read-file' || !Number.isSafeInteger(index) || index < 0 || index >= Math.ceil(stored.file.size / CHUNK)) {
        throw new Error('照片分段无效。');
      }
      const bytes = new Uint8Array(await stored.file.slice(index * CHUNK, (index + 1) * CHUNK).arrayBuffer());
      return bytes.toBase64 ? bytes.toBase64() : btoa(Array.from(bytes, c => String.fromCharCode(c)).join(''));
    }
    if (typeof upload !== 'string' || !UUID.test(upload)) throw new Error('照片传输编号无效。');
    const prefix = [sender.tab.id, upload];
    const range = IDBKeyRange.bound([...prefix, 0], [...prefix, Number.MAX_SAFE_INTEGER]);
    if (op === 'cancel-file') return transact('pieces', 'readwrite', tx => tx.objectStore('pieces').delete(range));
    if (op === 'chunk') {
      if (!Number.isSafeInteger(index) || index < 0 || typeof data !== 'string' || data.length > Math.ceil(CHUNK / 3) * 4) {
        throw new Error('照片分段无效。');
      }
      const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), c => c.charCodeAt(0));
      if (!bytes.length || bytes.length > CHUNK) throw new Error('照片分段无效。');
      return transact('pieces', 'readwrite', tx => tx.objectStore('pieces').put({bytes, savedAt: Date.now()}, [...prefix, index]));
    }
    if (op !== 'commit-file') throw new Error('不支持该操作。');
    const id = rowKey(store, row);
    const file = row.file;
    if (row.group !== group || typeof file?.name !== 'string' || typeof file.type !== 'string' ||
        !Number.isSafeInteger(file.size) || file.size < 0 || !Number.isSafeInteger(file.lastModified)) {
      throw new Error('照片文件信息无效。');
    }
    return transact(['photos', 'pieces'], 'readwrite', tx => {
      const photos = tx.objectStore('photos');
      const pieces = tx.objectStore('pieces');
      const old = photos.get(id);
      old.onsuccess = () => {
        if (old.result) {
          if (migration !== true) return tx.abort();
          pieces.delete(range);
          return;
        }
        const pending = pieces.getAll(range);
        pending.onsuccess = () => {
          const parts = pending.result.map(piece => piece.bytes);
          if (parts.length !== Math.ceil(file.size / CHUNK) ||
              !parts.every((part, i) => part.length === Math.min(CHUNK, file.size - i * CHUNK))) return tx.abort();
          photos.add({...row, file: new File(parts, file.name, file)});
          pieces.delete(range);
        };
      };
    });
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.tool !== 'private-vault' || sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
        !Number.isInteger(sender.tab?.id) || Boolean(sender.tab.incognito) !== incognito || sender.origin !== ORIGIN ||
        (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return;
    let url;
    try { url = new URL(sender.url); } catch { return; }
    if (url.origin !== ORIGIN) return;
    operate(message, sender).then(value => reply({value}), () => reply({error: '无法完成扩展私有存储操作，旧数据会保留。'}));
    return true;
  });

  chrome.tabs.onRemoved.addListener(tabId => {
    const range = IDBKeyRange.bound([tabId], [tabId, []]);
    void transact('pieces', 'readwrite', tx => tx.objectStore('pieces').delete(range)).catch(() => {});
  });
})();
