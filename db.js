// 浏览器原生 IndexedDB 大容量存储封装（题库、做题记录、错题本、笔迹、收藏、笔记、图片）
(function () {
  const DB_NAME = "GongkaoShuatiDB_v3";
  const DB_VERSION = 2;
  const STORES = ["questions", "records", "strokes", "sessions"];

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("当前浏览器不支持 IndexedDB"));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("questions")) {
          db.createObjectStore("questions", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("records")) {
          db.createObjectStore("records", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("strokes")) {
          db.createObjectStore("strokes", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("sessions")) {
          db.createObjectStore("sessions", { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("打开 IndexedDB 失败"));
    });
    return dbPromise;
  }

  async function withStore(storeName, mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      try {
        result = fn(store);
      } catch (err) {
        reject(err);
        return;
      }
      tx.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
      tx.onerror = () => reject(tx.error || new Error("IndexedDB 事务失败"));
    });
  }

  async function getAll(storeName) {
    return withStore(storeName, "readonly", (store) => store.getAll());
  }

  async function put(storeName, item) {
    return withStore(storeName, "readwrite", (store) => store.put(item));
  }

  async function putMany(storeName, items) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error("批量写入失败"));
    });
  }

  async function clearStore(storeName) {
    return withStore(storeName, "readwrite", (store) => store.clear());
  }

  async function exportAll() {
    const [questions, records, strokes, sessions] = await Promise.all([
      getAll("questions"),
      getAll("records"),
      getAll("strokes"),
      getAll("sessions")
    ]);
    return {
      schemaVersion: 4,
      exportedAt: new Date().toISOString(),
      questions,
      records,
      strokes,
      sessions
    };
  }

  async function importAll(payload) {
    for (const name of STORES) {
      await clearStore(name);
    }
    if (Array.isArray(payload.questions) && payload.questions.length) {
      await putMany("questions", payload.questions);
    }
    if (Array.isArray(payload.records) && payload.records.length) {
      await putMany("records", payload.records);
    }
    if (Array.isArray(payload.strokes) && payload.strokes.length) {
      await putMany("strokes", payload.strokes);
    }
    if (Array.isArray(payload.sessions) && payload.sessions.length) {
      await putMany("sessions", payload.sessions);
    }
  }

  window.AppDB = {
    openDB,
    getAll,
    put,
    putMany,
    clearStore,
    exportAll,
    importAll
  };
})();
