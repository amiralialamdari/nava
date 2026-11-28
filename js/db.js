// IndexedDB wrapper — all music, covers and playlists live on the device.
const DB_NAME = 'nava';
const DB_VER = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of ['tracks', 'playlists']) {
        if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'id' });
      }
      for (const s of ['audio', 'covers', 'meta']) {
        if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
      }
    };
    r.onsuccess = () => {
      const d = r.result;
      d.onversionchange = () => d.close();
      resolve(d);
    };
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('db blocked'));
  });
  return dbp;
}

const done = (t) => new Promise((res, rej) => {
  t.oncomplete = () => res();
  t.onerror = () => rej(t.error);
  t.onabort = () => rej(t.error || new Error('aborted'));
});
const req = (r) => new Promise((res, rej) => {
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});

// Some older iOS builds can't store Blobs in IndexedDB; fall back to ArrayBuffer.
async function packBlob(blob) {
  return { buf: await blob.arrayBuffer(), type: blob.type };
}
export function unpackBlob(v) {
  if (!v) return null;
  if (v instanceof Blob) return v;
  if (v.buf) return new Blob([v.buf], { type: v.type || '' });
  return null;
}

export const db = {
  async get(store, key) {
    const d = await open();
    return req(d.transaction(store).objectStore(store).get(key));
  },
  async getAll(store) {
    const d = await open();
    return req(d.transaction(store).objectStore(store).getAll());
  },
  async put(store, value, key) {
    const d = await open();
    const t = d.transaction(store, 'readwrite');
    const s = t.objectStore(store);
    key === undefined ? s.put(value) : s.put(value, key);
    return done(t);
  },
  async putBlob(store, blob, key) {
    try {
      await this.put(store, blob, key);
    } catch (e) {
      await this.put(store, await packBlob(blob), key);
    }
  },
  async getBlob(store, key) {
    return unpackBlob(await this.get(store, key));
  },
  async del(store, key) {
    const d = await open();
    const t = d.transaction(store, 'readwrite');
    t.objectStore(store).delete(key);
    return done(t);
  },
  async clearAll() {
    const d = await open();
    const names = ['tracks', 'playlists', 'audio', 'covers', 'meta'];
    const t = d.transaction(names, 'readwrite');
    names.forEach((n) => t.objectStore(n).clear());
    return done(t);
  },
};
