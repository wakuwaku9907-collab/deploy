// 浏览器原生 IndexedDB 大容量存储封装（题库、做题记录、错题本、笔迹、收藏、笔记、图片）
(function () {
  const DB_NAME = "GongkaoShuatiDB_v3";
  const DB_VERSION = 3;
  const STORES = ["questions", "records", "strokes", "sessions", "activeSession"];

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
        if (!db.objectStoreNames.contains("activeSession")) {
          db.createObjectStore("activeSession", { keyPath: "id" });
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

  async function get(storeName, key) {
    return withStore(storeName, "readonly", (store) => store.get(key));
  }

  async function put(storeName, item) {
    return withStore(storeName, "readwrite", (store) => store.put(item));
  }

  async function deleteKey(storeName, key) {
    return withStore(storeName, "readwrite", (store) => store.delete(key));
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
      backupType: "full",
      schemaVersion: 4,
      exportedAt: new Date().toISOString(),
      questions,
      records,
      strokes,
      sessions
    };
  }

  // 轻量进度备份：仅导出用户动态进度（做题记录、错题本、收藏、笔记、笔迹、套卷历史，可选手动新增题目），绝不导出内置题库
  async function exportProgressOnly(includeCustomQuestions = true) {
    const [records, strokes, sessions, allQuestions] = await Promise.all([
      getAll("records"),
      getAll("strokes"),
      getAll("sessions"),
      includeCustomQuestions ? getAll("questions") : Promise.resolve([])
    ]);
    const customQuestions = includeCustomQuestions
      ? (allQuestions || []).filter((q) => q && typeof q.id === "string" && q.id.startsWith("manual_"))
      : [];
    return {
      backupType: "progress_only",
      version: 1,
      exportedAt: new Date().toISOString(),
      records: records || [],
      strokes: strokes || [],
      sessions: sessions || [],
      customQuestions
    };
  }

  // 轻量进度恢复：绝不清空当前内置题库，按 ID 合并/覆盖进度、错题、收藏、笔记与笔迹
  async function importProgressOnly(payload) {
    const records = Array.isArray(payload.records) ? payload.records.filter((r) => r && r.id) : [];
    const strokes = Array.isArray(payload.strokes) ? payload.strokes.filter((s) => s && s.key) : [];
    const sessions = Array.isArray(payload.sessions) ? payload.sessions.filter((s) => s && s.id) : [];
    const customQuestions = Array.isArray(payload.customQuestions) ? payload.customQuestions.filter((q) => q && q.id) : [];

    if (records.length) await putMany("records", records);
    if (strokes.length) await putMany("strokes", strokes);
    if (sessions.length) await putMany("sessions", sessions);
    if (customQuestions.length) await putMany("questions", customQuestions);

    const wrongCount = records.filter((r) => r.inWrongBook).length;
    return {
      recordsCount: records.length,
      wrongCount,
      strokesCount: strokes.length,
      sessionsCount: sessions.length,
      customQuestionsCount: customQuestions.length
    };
  }

  async function importAll(payload) {
    for (const name of ["questions", "records", "strokes", "sessions"]) {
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
    get,
    put,
    deleteKey,
    putMany,
    clearStore,
    exportAll,
    exportProgressOnly,
    importProgressOnly,
    importAll
  };
})();
