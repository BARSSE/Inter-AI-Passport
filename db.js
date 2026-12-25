const DB = {
  open() {
    return this.p ||= new Promise((ok, ko) => {
      const r = indexedDB.open('inter-ai-passport', 3);
      r.onupgradeneeded = () => ['conversations', 'files', 'images', 'projects'].forEach(s => r.result.objectStoreNames.contains(s) || r.result.createObjectStore(s, {keyPath: 'id'}));
      r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
    });
  },
  async run(store, mode, fn) {
    const db = await this.open();
    return new Promise((ok, ko) => {
      const t = db.transaction(store, mode), req = fn(t.objectStore(store));
      t.oncomplete = () => ok(req.result); t.onerror = t.onabort = () => ko(t.error);
    });
  },
  all(s) { return this.run(s, 'readonly', o => o.getAll()); },
  get(s, id) { return this.run(s, 'readonly', o => o.get(id)); },
  put(s, v) { return this.run(s, 'readwrite', o => o.put(v)); }
};
