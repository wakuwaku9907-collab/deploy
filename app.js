(function () {
  const PREFS_KEY = "gongkao_shuati_prefs_v3";
  const DRAFT_KEY = "gongkao_shuati_draft_v3";
  const $ = (id) => document.getElementById(id);

  // 界面偏好设置（保存在 localStorage）
  function loadPrefs() {
    const def = {
      mode: "submit", // submit | instant | exam
      theme: "paper", // paper(默认护眼米黄) | light | dark
      focusMode: false,
      pencilOnly: true,
      penWidth: 2.2,
      fontSize: 17,
      lineHeight: "2.1",
      customPresets: []
    };
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      return raw ? Object.assign(def, JSON.parse(raw)) : def;
    } catch (_) {
      return def;
    }
  }

  let prefs = loadPrefs();
  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (_) {}
  }

  // 内存态（持久化在 IndexedDB）
  let questions = [];
  let recordsMap = {}; // id -> record
  let strokesMap = {}; // key ('q:id' | 'm:materialId' | 'scratchpad') -> strokes[]
  let sessionsList = []; // 练习/模考套卷历史记录

  let currentView = "practice"; // practice | wrong | history | fav | print
  let wrongCategory = "ALL"; // ALL | 政治理论 | 常识判断 | 言语理解与表达 | 数量关系 | 判断推理 | 资料分析
  let currentTool = "select";
  let sessionIds = []; // 当前刷题队列 ID 列表
  let currentSessionTitle = "日常刷题练习";
  let currentIndex = 0;

  // 双计时器
  let sessionElapsedSec = 0;
  let questionElapsedSec = 0;
  let tickTimerId = null;

  // 限时模考状态
  let exam = {
    active: false,
    durationSec: 900,
    remainingSec: 900,
    startedAt: 0,
    answers: {}
  };

  // 抽题配置状态（保留用于“按相同配置再抽一组”）
  let drawConfig = {
    mode: "subType", // subType | module | proportion
    yearPreset: "all", // all | 3 | 5 | 10 | range | pick
    yearFrom: "",
    yearTo: "",
    pickedYears: [],
    includeNoYear: true,
    source: "undone", // undone(默认) | all | wrong | fav
    backfillDone: false, // 未做题不足时是否用已做题补足（默认关闭）
    selectedSubTypes: new Set(), // "module||subType"
    selectedModules: new Set(),
    quotas: {}, // module -> number
    subQuotas: {}, // module -> { subType -> number }
    materialQuotas: { 文字型: 1, 表格型: 1, 图表型: 1, 综合型: 1 }, // 资料分析4类材料篇数
    expandedModules: new Set(),
    presetExamMinutes: 90,
    count: 10, // 0 = 全部
    order: "grouped" // grouped(默认) | random | seq
  };

  let manualImageBase64 = "";
  let stemCanvasEngine = null;
  let materialCanvasEngine = null;
  let scratchpadEngine = null;
  let toastTimer = null;

  function showToast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // 安全渲染含内联公式图的文本（仅放行 <img class="inline-formula" src="./images/..." />）
  function setRichText(el, text) {
    const raw = String(text || "");
    if (!raw.includes("inline-formula")) {
      el.textContent = raw;
      return;
    }
    const tokens = [];
    const placeholderText = raw.replace(
      /<img\s+class="inline-formula"\s+src="(\.\/images\/[A-Za-z0-9._-]+)"\s*\/?>/g,
      (_, src) => {
        const idx = tokens.length;
        tokens.push(`<img class="inline-formula" src="${src}" alt="公式" />`);
        return `__FORMULA_TOKEN_${idx}__`;
      }
    );
    let safe = escapeHtml(placeholderText).replace(/\n/g, "<br>");
    tokens.forEach((imgTag, idx) => {
      safe = safe.replace(`__FORMULA_TOKEN_${idx}__`, imgTag);
    });
    el.innerHTML = safe;
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function getRecord(qId) {
    if (!recordsMap[qId]) {
      recordsMap[qId] = {
        id: qId,
        selected: "",
        submitted: false,
        isCorrect: false,
        wrongCount: 0,
        lastWrongAt: 0,
        inWrongBook: false,
        fav: false,
        note: "",
        excludedKeys: [],
        timeSpentSec: 0
      };
    }
    return recordsMap[qId];
  }

  function persistRecord(qId) {
    const rec = getRecord(qId);
    window.AppDB.put("records", rec).catch((e) => console.error("保存记录失败", e));
  }

  function persistStroke(key, strokes) {
    strokesMap[key] = strokes;
    window.AppDB.put("strokes", { key, strokes }).catch((e) => console.error("保存笔迹失败", e));
  }

  function getQuestionById(qId) {
    return questions.find((q) => q.id === qId) || null;
  }

  function getCurrentQuestion() {
    if (!sessionIds.length) return null;
    if (currentIndex < 0) currentIndex = 0;
    if (currentIndex >= sessionIds.length) currentIndex = sessionIds.length - 1;
    return getQuestionById(sessionIds[currentIndex]);
  }

  // 初始化 IndexedDB 数据
  async function loadAllFromDB() {
    await window.AppDB.openDB();
    const [dbQuestions, dbRecords, dbStrokes, dbSessions] = await Promise.all([
      window.AppDB.getAll("questions"),
      window.AppDB.getAll("records"),
      window.AppDB.getAll("strokes"),
      window.AppDB.getAll("sessions").catch(() => [])
    ]);

    if (!dbQuestions || dbQuestions.length === 0) {
      questions = window.DEFAULT_QUESTIONS.map((q, i) => window.QuestionUtils.normalizeQuestion(q, i));
      window.QuestionUtils.assignMaterialTypesForBank(questions);
      await window.AppDB.putMany("questions", questions);
    } else {
      questions = dbQuestions.map((q, i) => window.QuestionUtils.normalizeQuestion(q, i)).filter(Boolean);
      window.QuestionUtils.assignMaterialTypesForBank(questions);
    }

    recordsMap = {};
    (dbRecords || []).forEach((r) => {
      if (r && r.id) recordsMap[r.id] = r;
    });

    strokesMap = {};
    (dbStrokes || []).forEach((s) => {
      if (s && s.key) strokesMap[s.key] = Array.isArray(s.strokes) ? s.strokes : [];
    });

    sessionsList = Array.isArray(dbSessions) ? dbSessions.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)) : [];
  }

  // ==================== 未交卷进度自动暂存与断点续刷 ====================
  function hasUnsubmittedInSession() {
    if (!sessionIds.length) return false;
    if (exam.active) return true;
    if (prefs.mode !== "submit") return false;
    return sessionIds.some((id) => {
      const r = recordsMap[id];
      return !r || !r.submitted;
    });
  }

  function saveDraftSnapshot() {
    if (currentView !== "practice" || !sessionIds.length) return;
    if (!exam.active && prefs.mode !== "submit") return;
    if (!hasUnsubmittedInSession()) return;

    const answers = {};
    const excluded = {};
    let selectedCount = 0;
    sessionIds.forEach((id) => {
      const sel = exam.active ? exam.answers[id] || "" : (recordsMap[id] && recordsMap[id].selected) || "";
      if (sel) {
        answers[id] = sel;
        selectedCount++;
      }
      if (recordsMap[id] && Array.isArray(recordsMap[id].excludedKeys) && recordsMap[id].excludedKeys.length) {
        excluded[id] = recordsMap[id].excludedKeys;
      }
    });

    const draft = {
      savedAt: Date.now(),
      sessionTitle: currentSessionTitle || "未交卷练习",
      sessionIds: sessionIds.slice(),
      currentIndex,
      mode: exam.active ? "exam" : prefs.mode,
      examActive: !!exam.active,
      examDurationSec: exam.durationSec || 900,
      examRemainingSec: exam.remainingSec || 900,
      sessionElapsedSec,
      questionElapsedSec,
      selectedCount,
      answers,
      excluded
    };
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch (_) {}
  }

  function loadDraftSnapshot() {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return null;
      const d = JSON.parse(raw);
      if (!d || !Array.isArray(d.sessionIds) || !d.sessionIds.length) return null;
      return d;
    } catch (_) {
      return null;
    }
  }

  function clearDraftSnapshot() {
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch (_) {}
    if ($("draftResumeBanner")) $("draftResumeBanner").classList.add("hidden");
  }

  function checkAndShowDraftBanner() {
    const draft = loadDraftSnapshot();
    const banner = $("draftResumeBanner");
    if (!draft || !banner) return;
    const validIds = draft.sessionIds.filter((id) => !!getQuestionById(id));
    if (!validIds.length) {
      clearDraftSnapshot();
      return;
    }
    const selCount = Object.keys(draft.answers || {}).filter((id) => !!draft.answers[id] && validIds.includes(id)).length;
    const modeLabel = draft.examActive ? "限时模考" : "先选后交练习";
    $("draftBannerText").textContent = `📌 检测到上次有未交卷的${modeLabel}「${draft.sessionTitle || "练习"}」（已选 ${selCount} / ${validIds.length} 题，已用时 ${formatMMSS(draft.sessionElapsedSec || 0)}），是否继续？`;
    banner.classList.remove("hidden");
  }

  function resumeDraftSnapshot() {
    const draft = loadDraftSnapshot();
    if (!draft) return;
    const validIds = draft.sessionIds.filter((id) => !!getQuestionById(id));
    if (!validIds.length) {
      clearDraftSnapshot();
      return showToast("草稿中的题目已不存在");
    }

    sessionIds = validIds;
    currentSessionTitle = draft.sessionTitle || "断点续刷练习";
    currentIndex = Math.min(Math.max(0, draft.currentIndex || 0), sessionIds.length - 1);
    sessionElapsedSec = draft.sessionElapsedSec || 0;
    questionElapsedSec = draft.questionElapsedSec || 0;

    Object.entries(draft.excluded || {}).forEach(([id, keys]) => {
      if (Array.isArray(keys)) getRecord(id).excludedKeys = keys;
    });

    if (draft.examActive) {
      exam = {
        active: true,
        durationSec: draft.examDurationSec || 900,
        remainingSec: Math.max(10, draft.examRemainingSec || 600),
        startedAt: Date.now() - sessionElapsedSec * 1000,
        answers: Object.assign({}, draft.answers || {})
      };
      $("examBanner").classList.remove("hidden");
      updateExamProgress();
      updateExamTimerUI();
    } else {
      exam.active = false;
      $("examBanner").classList.add("hidden");
      prefs.mode = "submit";
      $("selMode").value = "submit";
      Object.entries(draft.answers || {}).forEach(([id, sel]) => {
        const rec = getRecord(id);
        if (!rec.submitted) rec.selected = sel;
      });
    }

    $("draftResumeBanner").classList.add("hidden");
    switchView("practice", true);
    showToast(`已恢复上次进度：第 ${currentIndex + 1} / ${sessionIds.length} 题`);
  }

  // 保存一次交卷/模考历史记录到 IndexedDB
  async function saveSessionRecord(title, qIds, durationSec) {
    let total = 0;
    let correct = 0;
    qIds.forEach((id) => {
      const q = getQuestionById(id);
      if (!q) return;
      total++;
      const r = recordsMap[id];
      if (r && r.submitted && r.isCorrect) correct++;
    });
    const sessionObj = {
      id: "sess_" + Date.now(),
      createdAt: Date.now(),
      title: title || "刷题练习",
      questionIds: qIds.slice(),
      total,
      correct,
      rate: total ? Math.round((correct / total) * 100) : 0,
      durationSec: Math.max(1, durationSec || 0)
    };
    sessionsList.unshift(sessionObj);
    await window.AppDB.put("sessions", sessionObj).catch((e) => console.error("保存套卷记录失败", e));
  }

  // 画布初始化
  function initCanvases() {
    stemCanvasEngine = new window.InkCanvas($("stemCanvas"), {
      getTool: () => currentTool,
      getPenWidth: () => prefs.penWidth,
      getPencilOnly: () => !!prefs.pencilOnly,
      onChange: (strokes) => {
        const q = getCurrentQuestion();
        if (!q) return;
        persistStroke("q:" + q.id, strokes);
      }
    });

    materialCanvasEngine = new window.InkCanvas($("materialCanvas"), {
      getTool: () => currentTool,
      getPenWidth: () => prefs.penWidth,
      getPencilOnly: () => !!prefs.pencilOnly,
      onChange: (strokes) => {
        const q = getCurrentQuestion();
        if (!q || !q.materialId) return;
        persistStroke("m:" + q.materialId, strokes);
      }
    });

    scratchpadEngine = new window.InkCanvas($("scratchpadCanvas"), {
      isScratchpad: true,
      getTool: () => currentTool,
      getPenWidth: () => prefs.penWidth,
      getPencilOnly: () => !!prefs.pencilOnly,
      onChange: (strokes) => {
        persistStroke("scratchpad", strokes);
      }
    });
    scratchpadEngine.setStrokes(strokesMap["scratchpad"] || []);
    syncCanvasModes();
  }

  function syncCanvasModes() {
    if (stemCanvasEngine) stemCanvasEngine.updateInteractionMode();
    if (materialCanvasEngine) materialCanvasEngine.updateInteractionMode();
    if (scratchpadEngine) scratchpadEngine.updateInteractionMode();
  }

  function applyPrefsUI() {
    document.documentElement.setAttribute("data-theme", prefs.theme || "paper");
    document.querySelectorAll("[data-theme-btn]").forEach((b) => {
      b.classList.toggle("active", b.dataset.themeBtn === (prefs.theme || "paper"));
    });
    document.body.classList.toggle("focus-mode", !!prefs.focusMode);
    if ($("btnFocusMode")) $("btnFocusMode").classList.toggle("active", !!prefs.focusMode);

    document.documentElement.style.setProperty("--stem-size", prefs.fontSize + "px");
    document.documentElement.style.setProperty("--stem-lh", prefs.lineHeight);
    document.querySelectorAll("[data-fontsize]").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.fontsize) === Number(prefs.fontSize));
    });
    $("selLineHeight").value = String(prefs.lineHeight);
    $("selPenWidth").value = String(prefs.penWidth);
    $("chkPencilOnly").checked = !!prefs.pencilOnly;
    $("pencilToggleLabel").classList.toggle("on", !!prefs.pencilOnly);
    $("selMode").value = prefs.mode === "exam" ? "submit" : prefs.mode;

    setTimeout(() => {
      if (stemCanvasEngine) stemCanvasEngine.resize();
      if (materialCanvasEngine) materialCanvasEngine.resize();
    }, 60);
  }

  // 双计时器每秒跳动 + 每5秒自动暂存未交卷草稿
  function startTickTimer() {
    clearInterval(tickTimerId);
    tickTimerId = setInterval(() => {
      if (currentView !== "print" && currentView !== "history" && sessionIds.length > 0) {
        sessionElapsedSec++;
        questionElapsedSec++;
        $("sessionTimerPill").textContent = "总用时 " + formatMMSS(sessionElapsedSec);
        $("questionTimerPill").textContent = "本题 " + formatMMSS(questionElapsedSec);
        if (sessionElapsedSec % 5 === 0) {
          saveDraftSnapshot();
        }
      }
      if (exam.active) {
        exam.remainingSec--;
        updateExamTimerUI();
        if (exam.remainingSec <= 0) {
          finishExam(true);
        }
      }
    }, 1000);
  }

  const WRONG_SIX_MODULES = [
    "政治理论",
    "常识判断",
    "言语理解与表达",
    "数量关系",
    "判断推理",
    "资料分析"
  ];

  function normalizeWrongModuleName(mod) {
    const m = String(mod || "未分类").trim();
    if (m === "言语理解") return "言语理解与表达";
    return m;
  }

  function renderWrongCategoryTabs() {
    const tabsWrap = $("wrongCategoryTabs");
    if (!tabsWrap) return;
    const wrongQuestions = questions.filter((q) => recordsMap[q.id] && recordsMap[q.id].inWrongBook);
    const counts = { ALL: wrongQuestions.length };
    WRONG_SIX_MODULES.forEach((m) => (counts[m] = 0));
    wrongQuestions.forEach((q) => {
      const m = normalizeWrongModuleName(q.module);
      counts[m] = (counts[m] || 0) + 1;
    });

    const tabKeys = ["ALL", ...WRONG_SIX_MODULES];
    // 如有自定义其他模块错题，也自动追加
    Object.keys(counts).forEach((k) => {
      if (!tabKeys.includes(k) && counts[k] > 0) tabKeys.push(k);
    });

    tabsWrap.innerHTML = "";
    tabKeys.forEach((key) => {
      const label = key === "ALL" ? "全部" : key;
      const cnt = counts[key] || 0;
      const btn = document.createElement("button");
      btn.className = "wrong-cat-tab" + (wrongCategory === key ? " active" : "");
      btn.textContent = `${label} (${cnt})`;
      btn.addEventListener("click", () => {
        wrongCategory = key;
        rebuildViewSession();
        renderCurrentQuestion();
      });
      tabsWrap.appendChild(btn);
    });

    const redoBtn = $("btnRedoWrongCategory");
    if (redoBtn) {
      const activeCnt = counts[wrongCategory] || 0;
      const activeLabel = wrongCategory === "ALL" ? "全部" : wrongCategory;
      redoBtn.textContent = `🔄 重刷「${activeLabel}」全部错题 (${activeCnt})`;
      redoBtn.disabled = activeCnt === 0;
    }
  }

  function updateBadges() {
    const wrongCount = questions.filter((q) => recordsMap[q.id] && recordsMap[q.id].inWrongBook).length;
    const favCount = questions.filter((q) => recordsMap[q.id] && recordsMap[q.id].fav).length;
    $("wrongBadge").textContent = wrongCount;
    $("favBadge").textContent = favCount;
    renderWrongCategoryTabs();
  }

  function renderAnswerSheet() {
    const grid = $("sheetGrid");
    grid.innerHTML = "";
    sessionIds.forEach((qId, idx) => {
      const rec = getRecord(qId);
      const btn = document.createElement("button");
      btn.className = "sheet-num";
      if (idx === currentIndex) btn.classList.add("current");

      if (exam.active) {
        if (exam.answers[qId]) btn.classList.add("selected");
      } else if (rec.submitted) {
        btn.classList.add(rec.isCorrect ? "correct" : "wrong");
      } else if (rec.selected) {
        btn.classList.add("selected");
      }

      btn.textContent = String(idx + 1);
      if (rec.fav) {
        const star = document.createElement("span");
        star.className = "fav-star";
        star.textContent = "★";
        btn.appendChild(star);
      }

      btn.addEventListener("click", () => {
        currentIndex = idx;
        questionElapsedSec = 0;
        saveDraftSnapshot();
        renderCurrentQuestion();
      });
      grid.appendChild(btn);
    });

    const showSubmitAll = !exam.active && prefs.mode === "submit" && currentView === "practice" && sessionIds.length > 0;
    if ($("btnSubmitAllTop")) $("btnSubmitAllTop").classList.toggle("hidden", !showSubmitAll);
    if ($("sheetSubmitWrap")) $("sheetSubmitWrap").classList.toggle("hidden", !showSubmitAll);
  }

  function renderGallery(wrapEl, images) {
    wrapEl.innerHTML = "";
    if (!images || !images.length) {
      wrapEl.classList.add("hidden");
      return;
    }
    wrapEl.classList.remove("hidden");
    images.forEach((src) => {
      const img = document.createElement("img");
      img.src = src;
      img.alt = "题目配图";
      img.onload = () => {
        if (stemCanvasEngine) stemCanvasEngine.resize();
        if (materialCanvasEngine) materialCanvasEngine.resize();
      };
      wrapEl.appendChild(img);
    });
  }

  function renderCurrentQuestion() {
    updateBadges();
    renderAnswerSheet();

    const q = getCurrentQuestion();
    const emptyEl = $("emptyState");
    const splitEl = $("splitLayout");

    if (!q) {
      emptyEl.classList.remove("hidden");
      splitEl.classList.add("hidden");
      $("emptyStateDesc").textContent =
        currentView === "wrong"
          ? "太棒了！错题本目前为空。"
          : currentView === "fav"
          ? "还没有收藏题目，点击右上角「☆ 收藏/存疑」即可加入。"
          : "当前筛选条件下没有题目，请点击「抽题 / 组卷」重新选择。";
      return;
    }

    emptyEl.classList.add("hidden");
    splitEl.classList.remove("hidden");
    const rec = getRecord(q.id);

    // 一材多题共享材料
    const matCard = $("materialCard");
    if (q.materialId) {
      splitEl.classList.add("has-material");
      matCard.classList.remove("hidden");
      $("materialIdTag").textContent = q.materialId;
      if (q.materialType) {
        $("materialTypeTag").classList.remove("hidden");
        $("materialTypeTag").textContent = q.materialType;
      } else {
        $("materialTypeTag").classList.add("hidden");
      }
      setRichText($("materialContent"), q.materialText || "");
      renderGallery($("materialImagesWrap"), q.materialImages || []);
      materialCanvasEngine.setStrokes(strokesMap["m:" + q.materialId] || []);
    } else {
      splitEl.classList.remove("has-material");
      matCard.classList.add("hidden");
    }

    // 题目顶部标签（含年份标签）
    $("qModuleTag").textContent = q.module || "未分类";
    $("qSubTypeTag").textContent = q.subType || "未细分";
    if (q.year) {
      $("qYearTag").classList.remove("hidden");
      $("qYearTag").textContent = `${q.year}年`;
    } else {
      $("qYearTag").classList.add("hidden");
    }
    if (q.source) {
      $("qSourceTag").classList.remove("hidden");
      $("qSourceTag").textContent = q.source;
    } else {
      $("qSourceTag").classList.add("hidden");
    }
    $("qIndexTag").textContent = `第 ${currentIndex + 1} / ${sessionIds.length} 题`;

    if (rec.wrongCount > 0) {
      $("qWrongCountTag").classList.remove("hidden");
      $("qWrongCountTag").textContent = `历史错 ${rec.wrongCount} 次`;
    } else {
      $("qWrongCountTag").classList.add("hidden");
    }

    $("btnToggleFav").textContent = rec.fav ? "★ 已收藏" : "☆ 收藏/存疑";
    $("btnToggleFav").classList.toggle("btn-warning", !!rec.fav);

    // 题干与图片 + 题干笔迹
    setRichText($("stemContent"), q.stem || "");
    renderGallery($("stemImagesWrap"), q.stemImages || []);
    stemCanvasEngine.setStrokes(strokesMap["q:" + q.id] || []);

    // 选项渲染（带右侧排除删除线按钮）
    const optionsEl = $("optionsList");
    optionsEl.innerHTML = "";
    const selectedVal = exam.active ? exam.answers[q.id] || "" : rec.selected;
    const showResult = !exam.active && rec.submitted;
    const excludedSet = new Set(Array.isArray(rec.excludedKeys) ? rec.excludedKeys : []);

    (q.options || []).forEach((opt) => {
      const row = document.createElement("div");
      row.className = "option-row";

      const btn = document.createElement("button");
      btn.className = "option-item";
      if (excludedSet.has(opt.key)) btn.classList.add("excluded");
      if (showResult) {
        if (opt.key === q.answer) btn.classList.add("correct");
        else if (opt.key === selectedVal && opt.key !== q.answer) btn.classList.add("wrong");
      } else if (opt.key === selectedVal) {
        btn.classList.add("selected");
      }

      btn.innerHTML = `<span class="option-key">${escapeHtml(opt.key)}</span><span class="option-text"></span>`;
      setRichText(btn.querySelector(".option-text"), opt.text || "");
      if (opt.image) {
        const img = document.createElement("img");
        img.src = opt.image;
        img.style.maxHeight = "80px";
        img.style.borderRadius = "6px";
        btn.appendChild(img);
      }
      btn.addEventListener("click", () => handleSelectOption(q, opt.key));

      const exBtn = document.createElement("button");
      exBtn.className = "exclude-btn" + (excludedSet.has(opt.key) ? " active" : "");
      exBtn.title = "排除干扰项（加删除线）";
      exBtn.textContent = "排除";
      exBtn.addEventListener("click", () => {
        if (excludedSet.has(opt.key)) excludedSet.delete(opt.key);
        else excludedSet.add(opt.key);
        rec.excludedKeys = Array.from(excludedSet);
        persistRecord(q.id);
        saveDraftSnapshot();
        renderCurrentQuestion();
      });

      row.appendChild(btn);
      row.appendChild(exBtn);
      optionsEl.appendChild(row);
    });

    // 底部按钮状态
    $("btnPrev").disabled = currentIndex <= 0;
    $("btnNext").disabled = currentIndex >= sessionIds.length - 1;

    const showConfirm = !exam.active && prefs.mode === "submit" && !rec.submitted;
    $("btnConfirmSubmit").classList.toggle("hidden", !showConfirm);
    $("btnConfirmSubmit").disabled = !rec.selected;

    $("btnRedoQuestion").classList.toggle("hidden", exam.active || !rec.submitted);
    $("btnClearAndRedo").classList.toggle("hidden", exam.active || !rec.submitted);
    $("btnMarkMastered").classList.toggle("hidden", exam.active || !rec.inWrongBook);

    // 解析区
    const analysisBox = $("analysisBox");
    if (showResult) {
      analysisBox.classList.remove("hidden");
      const statusEl = $("analysisStatus");
      statusEl.className = "analysis-status " + (rec.isCorrect ? "ok" : "err");
      statusEl.textContent = rec.isCorrect
        ? `✅ 回答正确！正确答案：${q.answer}（本题耗时 ${rec.timeSpentSec || 1} 秒）`
        : `❌ 回答错误！你的选择：${rec.selected || "未选"}，正确答案：${q.answer}（本题耗时 ${rec.timeSpentSec || 1} 秒）`;
      setRichText($("analysisText"), q.analysis || "暂无解析。");
    } else {
      analysisBox.classList.add("hidden");
    }

    $("noteTextarea").value = rec.note || "";

    requestAnimationFrame(() => {
      stemCanvasEngine.resize();
      if (q.materialId) materialCanvasEngine.resize();
    });
  }

  function handleSelectOption(q, key) {
    if (exam.active) {
      exam.answers[q.id] = key;
      updateExamProgress();
      saveDraftSnapshot();
      renderCurrentQuestion();
      return;
    }
    const rec = getRecord(q.id);
    if (rec.submitted) return;

    rec.selected = key;
    if (prefs.mode === "instant") {
      gradeQuestion(q, rec);
    } else {
      persistRecord(q.id);
      saveDraftSnapshot();
      renderCurrentQuestion();
    }
  }

  function gradeQuestion(q, rec) {
    rec.submitted = true;
    rec.isCorrect = rec.selected === q.answer;
    rec.timeSpentSec = Math.max(1, questionElapsedSec);
    if (!rec.isCorrect) {
      rec.wrongCount = (rec.wrongCount || 0) + 1;
      rec.lastWrongAt = Date.now();
      rec.inWrongBook = true;
    }
    persistRecord(q.id);
    renderCurrentQuestion();
  }

  // ==================== 年份筛选 + 三种抽题组卷引擎（严格无放回去重） ====================
  function matchesYearFilter(q) {
    const nowYear = new Date().getFullYear();
    if (!q.year) return !!drawConfig.includeNoYear;
    if (drawConfig.yearPreset === "all") return true;
    if (drawConfig.yearPreset === "3") return q.year >= nowYear - 2;
    if (drawConfig.yearPreset === "5") return q.year >= nowYear - 4;
    if (drawConfig.yearPreset === "10") return q.year >= nowYear - 9;
    if (drawConfig.yearPreset === "range") {
      const from = Number(drawConfig.yearFrom) || 1900;
      const to = Number(drawConfig.yearTo) || 2099;
      return q.year >= from && q.year <= to;
    }
    if (drawConfig.yearPreset === "pick") {
      if (!drawConfig.pickedYears.length) return true;
      return drawConfig.pickedYears.includes(q.year);
    }
    return true;
  }

  function getYearFilteredPool(overrideSource) {
    const src = overrideSource || drawConfig.source;
    return questions.filter((q) => {
      const rec = recordsMap[q.id];
      if (src === "undone" && rec && rec.submitted) return false;
      if (src === "done" && !(rec && rec.submitted)) return false;
      if (src === "wrong" && !(rec && rec.inWrongBook)) return false;
      if (src === "fav" && !(rec && rec.fav)) return false;
      return matchesYearFilter(q);
    });
  }

  // 将题目按 materialId 分组，保证一材多题整组抽取绝不拆散
  function groupQuestionsByMaterial(list) {
    const groups = [];
    const matMap = new Map();
    for (const q of list) {
      if (q.materialId) {
        if (!matMap.has(q.materialId)) {
          const g = [q];
          matMap.set(q.materialId, g);
          groups.push(g);
        } else {
          matMap.get(q.materialId).push(q);
        }
      } else {
        groups.push([q]);
      }
    }
    return groups;
  }

  function shuffleArray(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // 严格无放回抽样（通过 seenIds 确保绝不重复；严格检查 picked.length + g.length <= limitCount 防止一拖五/篇章阅读超额）
  function pickQuestionsPreservingMaterials(pool, limitCount, order, seenIds) {
    const used = seenIds || new Set();
    const dedupPool = pool.filter((q) => !used.has(q.id));
    let groups = groupQuestionsByMaterial(dedupPool);
    if (order === "random" || order === "grouped") groups = shuffleArray(groups);

    const picked = [];
    for (const g of groups) {
      if (limitCount > 0 && picked.length >= limitCount) break;
      // 严防多题组超额：如果加入该组会超过上限，则跳过该组，继续找单题或刚好放得下的组
      if (limitCount > 0 && picked.length + g.length > limitCount) continue;
      for (const q of g) {
        if (!used.has(q.id)) {
          used.add(q.id);
          picked.push(q);
        }
      }
    }
    return picked;
  }

  // 六大模块固定顺序 + 各模块内部细分题型固定先后顺序（严格按真实试卷排列，同题型内随机，一材多题不拆散）
  const MODULE_ORDER = ["政治理论", "常识判断", "言语理解与表达", "言语理解", "数量关系", "判断推理", "资料分析"];
  const ZL_MAT_ORDER = ["表格型", "图表型", "文字型", "综合型"];

  function getSubTypeRank(mod, subType, materialType) {
    const s = String(subType || "");
    if (mod === "言语理解与表达" || mod === "言语理解") {
      if (/(逻辑填空|选词填空|实词|成语|虚词)/.test(s)) return 10;
      if (/(中心理解|主旨)/.test(s)) return 20;
      if (/意图/.test(s)) return 21;
      if (/细节/.test(s)) return 22;
      if (/标题/.test(s)) return 23;
      if (/(词句理解|词句)/.test(s)) return 24;
      if (/(片段阅读|态度)/.test(s)) return 25;
      if (/(语句排序|排序)/.test(s)) return 30;
      if (/语句填空/.test(s)) return 31;
      if (/(接语|下文推断|语句表达)/.test(s)) return 32;
      return 90;
    }
    if (mod === "判断推理") {
      if (/(图形推理|图推)/.test(s)) return 10;
      if (/(定义判断|定义)/.test(s)) return 20;
      if (/(类比推理|类比)/.test(s)) return 30;
      if (/(逻辑判断|削弱|加强|翻译|真假|组合|排列|结论)/.test(s)) return 40;
      return 90;
    }
    if (mod === "资料分析") {
      const idx = ZL_MAT_ORDER.indexOf(materialType || "");
      return idx === -1 ? 90 : idx * 10;
    }
    return 50;
  }

  function sortGroupedByModuleAndSubType(list) {
    const groups = groupQuestionsByMaterial(list);
    const buckets = new Map();
    groups.forEach((g) => {
      const first = g[0];
      const mod = first.module || "未分类";
      const sub = mod === "资料分析" ? first.materialType || "文字型" : first.subType || "未细分";
      const rank = getSubTypeRank(mod, first.subType, first.materialType);
      const key = `${mod}||${String(rank).padStart(2, "0")}||${sub}`;
      if (!buckets.has(key)) buckets.set(key, { mod, rank, sub, items: [] });
      buckets.get(key).items.push(g);
    });

    const sortedBuckets = Array.from(buckets.values()).sort((a, b) => {
      const ia = MODULE_ORDER.indexOf(a.mod);
      const ib = MODULE_ORDER.indexOf(b.mod);
      if (ia !== ib) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      if (a.mod !== b.mod) return a.mod.localeCompare(b.mod, "zh-CN");
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.sub.localeCompare(b.sub, "zh-CN");
    });

    const result = [];
    sortedBuckets.forEach((b) => {
      const shuffledGroups = shuffleArray(b.items);
      shuffledGroups.forEach((g) => result.push(...g));
    });
    return result;
  }

  // 根据预设的关键词自动匹配题库中真实存在的模块与细分题型
  function resolveModuleAlias(presetMod, availableMods) {
    if (availableMods.includes(presetMod)) return presetMod;
    if (presetMod === "言语理解与表达" && availableMods.includes("言语理解")) return "言语理解";
    if (presetMod === "言语理解" && availableMods.includes("言语理解与表达")) return "言语理解与表达";
    return presetMod;
  }

  // 资料分析按材料类型（文字型/表格型/图表型/综合型）均衡整组抽题，缺额自动从其他类型补足
  const MATERIAL_TYPES = ["文字型", "表格型", "图表型", "综合型"];

  function pickMaterialsBalanced(modPool, modDonePool, matQuotas, fallbackTotalQs, seenIds, backfillDone) {
    const pickFromList = (list) => {
      const dedup = list.filter((q) => !seenIds.has(q.id));
      // 过滤掉超过 6 题的异常超大材料组，并优先把标准 5 题一篇的材料排在前面
      const validGroups = groupQuestionsByMaterial(dedup).filter((g) => g.length <= 6);
      const std5 = shuffleArray(validGroups.filter((g) => g.length === 5));
      const others = shuffleArray(validGroups.filter((g) => g.length !== 5));
      const groups = [...std5, ...others];

      const byType = { 文字型: [], 表格型: [], 图表型: [], 综合型: [] };
      groups.forEach((g) => {
        const mt = g[0].materialType || "文字型";
        if (!byType[mt]) byType[mt] = [];
        byType[mt].push(g);
      });
      return byType;
    };

    const byType = pickFromList(modPool);
    const chosenGroups = [];
    const shortfallTypes = [];
    let targetPassages = MATERIAL_TYPES.reduce((s, t) => s + (Number(matQuotas[t]) || 0), 0);
    if (targetPassages <= 0 && fallbackTotalQs > 0) {
      targetPassages = Math.max(1, Math.round(fallbackTotalQs / 5));
    }

    // 第一轮：按设定的各材料类型篇数抽取
    let deficitPassages = 0;
    MATERIAL_TYPES.forEach((t) => {
      const want = Number(matQuotas[t]) || 0;
      const avail = byType[t] || [];
      const take = Math.min(want, avail.length);
      for (let i = 0; i < take; i++) chosenGroups.push(avail.shift());
      if (take < want) {
        deficitPassages += want - take;
        shortfallTypes.push(t);
      }
    });

    // 第二轮：若有某类材料不足，自动从其他有余量的材料类型中轮询补足
    while (deficitPassages > 0) {
      let added = false;
      for (const t of MATERIAL_TYPES) {
        if (deficitPassages <= 0) break;
        if (byType[t] && byType[t].length > 0) {
          chosenGroups.push(byType[t].shift());
          deficitPassages--;
          added = true;
        }
      }
      if (!added) break;
    }

    // 第三轮：若开启了已做题补足且仍不足篇数
    if (deficitPassages > 0 && backfillDone && modDonePool.length) {
      const doneByType = pickFromList(modDonePool);
      while (deficitPassages > 0) {
        let added = false;
        for (const t of MATERIAL_TYPES) {
          if (deficitPassages <= 0) break;
          if (doneByType[t] && doneByType[t].length > 0) {
            chosenGroups.push(doneByType[t].shift());
            deficitPassages--;
            added = true;
          }
        }
        if (!added) break;
      }
    }

    const picked = [];
    chosenGroups.forEach((g) => {
      g.forEach((q) => {
        if (!seenIds.has(q.id)) {
          seenIds.add(q.id);
          picked.push(q);
        }
      });
    });
    return { picked, shortfallTypes };
  }

  function applyPresetToDrawConfig(preset, tree) {
    const availMods = Object.keys(tree);
    drawConfig.quotas = {};
    drawConfig.subQuotas = {};
    drawConfig.presetExamMinutes = preset.examMinutes || 90;

    // 资料分析预设自动匹配材料篇数（4篇=1+1+1+1，3篇=1+1+1+0）
    const zlQuota = Number((preset.quotas || {})["资料分析"]) || 0;
    if (zlQuota >= 20) {
      drawConfig.materialQuotas = { 文字型: 1, 表格型: 1, 图表型: 1, 综合型: 1 };
    } else if (zlQuota >= 15) {
      drawConfig.materialQuotas = { 文字型: 1, 表格型: 1, 图表型: 1, 综合型: 0 };
    } else if (zlQuota > 0) {
      drawConfig.materialQuotas = { 文字型: 1, 表格型: 1, 图表型: 0, 综合型: 0 };
    }

    Object.entries(preset.quotas || {}).forEach(([pm, qCount]) => {
      const realMod = resolveModuleAlias(pm, availMods);
      drawConfig.quotas[realMod] = qCount;
    });

    const kwGroups = window.SUBTYPE_KEYWORD_GROUPS || {};
    Object.entries(preset.subQuotas || {}).forEach(([pm, subObj]) => {
      const realMod = resolveModuleAlias(pm, availMods);
      const realSubs = tree[realMod] ? Object.keys(tree[realMod].subs) : [];
      drawConfig.subQuotas[realMod] = {};

      Object.entries(subObj || {}).forEach(([presetSub, count]) => {
        if (realSubs.includes(presetSub)) {
          drawConfig.subQuotas[realMod][presetSub] = (drawConfig.subQuotas[realMod][presetSub] || 0) + count;
          return;
        }
        const kws = kwGroups[presetSub] || [presetSub];
        const matched = realSubs.filter((rs) => kws.some((kw) => rs.includes(kw)));
        if (matched.length > 0) {
          // 按各真实细分题型的可用题数比例分配配额
          const totalAvail = matched.reduce((s, rs) => s + (tree[realMod].subs[rs].total || 0), 0) || matched.length;
          let remain = count;
          matched.forEach((rs, idx) => {
            const share = idx === matched.length - 1 ? remain : Math.round((count * (tree[realMod].subs[rs].total || 1)) / totalAvail);
            const take = Math.max(0, Math.min(remain, share));
            if (take > 0) {
              drawConfig.subQuotas[realMod][rs] = (drawConfig.subQuotas[realMod][rs] || 0) + take;
              remain -= take;
            }
          });
        }
      });
    });
  }

  function renderDrawModalContent() {
    const pool = getYearFilteredPool();

    // 具体年份多选区
    const allYears = Array.from(new Set(questions.map((q) => q.year).filter(Boolean))).sort((a, b) => b - a);
    const pickBox = $("yearPickBox");
    pickBox.innerHTML = "";
    allYears.forEach((y) => {
      const label = document.createElement("label");
      label.className = "chip-check";
      const checked = drawConfig.pickedYears.includes(y);
      label.innerHTML = `<input type="checkbox" ${checked ? "checked" : ""}/><span>${y}年</span>`;
      label.querySelector("input").addEventListener("change", (e) => {
        if (e.target.checked) {
          if (!drawConfig.pickedYears.includes(y)) drawConfig.pickedYears.push(y);
        } else {
          drawConfig.pickedYears = drawConfig.pickedYears.filter((x) => x !== y);
        }
        renderDrawModalContent();
      });
      pickBox.appendChild(label);
    });

    // 统计 module -> subType
    const tree = {};
    pool.forEach((q) => {
      const m = q.module || "未分类";
      const s = q.subType || "未细分";
      if (!tree[m]) tree[m] = { total: 0, undone: 0, subs: {} };
      tree[m].total++;
      const isUndone = !(recordsMap[q.id] && recordsMap[q.id].submitted);
      if (isUndone) tree[m].undone++;
      if (!tree[m].subs[s]) tree[m].subs[s] = { total: 0, undone: 0 };
      tree[m].subs[s].total++;
      if (isUndone) tree[m].subs[s].undone++;
    });

    const container = $("drawModeContainer");
    container.innerHTML = "";
    $("drawCountSection").classList.toggle("hidden", drawConfig.mode === "proportion");

    if (drawConfig.mode === "subType") {
      const box = document.createElement("div");
      box.className = "section-box";
      box.innerHTML = `<div class="section-title">🌳 选择细分题型（已按上方年份与来源实时过滤）</div>`;
      const mods = Object.keys(tree);
      if (!mods.length) {
        box.innerHTML += `<p style="color:var(--muted);margin:0;">当前年份与来源条件下暂无可用题目。</p>`;
      } else {
        mods.forEach((m) => {
          const modDiv = document.createElement("div");
          modDiv.className = "tree-module";
          modDiv.innerHTML = `<div class="tree-module-head"><span>${escapeHtml(m)}（共 ${tree[m].total} 题 / 未做 ${tree[m].undone}）</span></div><div class="tree-sub-list"></div>`;
          const subWrap = modDiv.querySelector(".tree-sub-list");
          Object.keys(tree[m].subs).forEach((s) => {
            const key = `${m}||${s}`;
            const st = tree[m].subs[s];
            const lb = document.createElement("label");
            lb.className = "chip-check";
            lb.innerHTML = `<input type="checkbox" ${drawConfig.selectedSubTypes.has(key) ? "checked" : ""}/><span>${escapeHtml(s)} (${st.total}题/未做${st.undone})</span>`;
            lb.querySelector("input").addEventListener("change", (e) => {
              if (e.target.checked) drawConfig.selectedSubTypes.add(key);
              else drawConfig.selectedSubTypes.delete(key);
              updateDrawSummaryHint(pool);
            });
            subWrap.appendChild(lb);
          });
          box.appendChild(modDiv);
        });
      }
      container.appendChild(box);
    } else if (drawConfig.mode === "module") {
      const box = document.createElement("div");
      box.className = "section-box";
      box.innerHTML = `<div class="section-title">📚 勾选大模块（混合抽取所选模块下的全部细分题型）</div>`;
      const wrap = document.createElement("div");
      wrap.className = "toolbar-group";
      const mods = Object.keys(tree);
      if (!mods.length) {
        wrap.innerHTML = `<span style="color:var(--muted);">当前年份与来源条件下暂无可用题目。</span>`;
      } else {
        mods.forEach((m) => {
          const lb = document.createElement("label");
          lb.className = "chip-check";
          lb.innerHTML = `<input type="checkbox" ${drawConfig.selectedModules.has(m) ? "checked" : ""}/><span>${escapeHtml(m)}（${tree[m].total}题 / 未做${tree[m].undone}）</span>`;
          lb.querySelector("input").addEventListener("change", (e) => {
            if (e.target.checked) drawConfig.selectedModules.add(m);
            else drawConfig.selectedModules.delete(m);
            updateDrawSummaryHint(pool);
          });
          wrap.appendChild(lb);
        });
      }
      box.appendChild(wrap);
      container.appendChild(box);
    } else {
      // 模式 C：按考试比例组卷（3套全真卷 + 6套单模块标准卷 + 两级细分题型配额展开）
      const box = document.createElement("div");
      box.className = "section-box";
      box.innerHTML = `<div class="section-title">⚖️ 按考试比例组卷（点击大模块可展开设置细分题型配额）</div>`;

      const fullRow = document.createElement("div");
      fullRow.className = "toolbar-group";
      fullRow.style.marginBottom = "8px";
      const singleRow = document.createElement("div");
      singleRow.className = "toolbar-group";
      singleRow.style.marginBottom = "10px";

      const allPresets = [...window.DEFAULT_PROPORTION_PRESETS, ...(prefs.customPresets || [])];
      allPresets.forEach((p) => {
        const b = document.createElement("button");
        b.className = "btn btn-sm" + (p.category === "full" ? " btn-primary" : "");
        b.textContent = p.name;
        b.addEventListener("click", () => {
          applyPresetToDrawConfig(p, tree);
          renderDrawModalContent();
          showToast(`已载入「${p.name}」（限时模考默认 ${p.examMinutes || 90} 分钟）`);
        });
        if (p.category === "full") fullRow.appendChild(b);
        else singleRow.appendChild(b);
      });

      const savePresetBtn = document.createElement("button");
      savePresetBtn.className = "btn btn-sm btn-warning";
      savePresetBtn.textContent = "💾 保存为自定义预设";
      savePresetBtn.addEventListener("click", () => {
        const name = prompt("请输入自定义预设名称（如：我的冲刺套卷）：");
        if (!name || !name.trim()) return;
        prefs.customPresets = prefs.customPresets || [];
        prefs.customPresets.push({
          id: "cp_" + Date.now(),
          name: name.trim(),
          category: "custom",
          examMinutes: drawConfig.presetExamMinutes || 90,
          quotas: Object.assign({}, drawConfig.quotas),
          subQuotas: JSON.parse(JSON.stringify(drawConfig.subQuotas || {}))
        });
        savePrefs();
        renderDrawModalContent();
        showToast("已保存自定义预设");
      });
      singleRow.appendChild(savePresetBtn);
      box.appendChild(fullRow);
      box.appendChild(singleRow);

      const allMods = Array.from(new Set([...Object.keys(tree), ...Object.keys(drawConfig.quotas)]));
      allMods.forEach((m) => {
        const avail = tree[m] ? tree[m].total : 0;
        const val = Number(drawConfig.quotas[m]) || 0;
        const isExpanded = drawConfig.expandedModules.has(m);
        const modSubs = tree[m] ? Object.keys(tree[m].subs) : [];

        const row = document.createElement("div");
        row.className = "quota-row";
        row.style.flexDirection = "column";
        row.style.alignItems = "stretch";
        row.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div style="cursor:pointer;" class="quota-mod-toggle">
              <span>${isExpanded ? "▾" : "▸"}</span>
              <strong>${escapeHtml(m)}</strong>
              <span style="color:var(--muted);margin-left:6px;">可用 ${avail} 题</span>
              ${val > avail ? `<span class="quota-warn" style="margin-left:6px;">最多仅 ${avail} 题</span>` : ""}
            </div>
            <input type="number" class="text-input quota-mod-inp" min="0" style="width:76px;" value="${val}" />
          </div>
          <div class="quota-sub-wrap ${isExpanded ? "" : "hidden"}" style="padding:8px 0 2px 18px;display:flex;flex-wrap:wrap;gap:8px;"></div>
        `;

        row.querySelector(".quota-mod-toggle").addEventListener("click", () => {
          if (drawConfig.expandedModules.has(m)) drawConfig.expandedModules.delete(m);
          else drawConfig.expandedModules.add(m);
          renderDrawModalContent();
        });

        row.querySelector(".quota-mod-inp").addEventListener("input", (e) => {
          drawConfig.quotas[m] = Math.max(0, Number(e.target.value) || 0);
          renderDrawModalContent();
        });

        const subWrap = row.querySelector(".quota-sub-wrap");
        if (m === "资料分析") {
          // 资料分析展开显示 4 种材料类型（文字型/表格型/图表型/综合型）的可用篇数与篇数微调
          const zlGroups = groupQuestionsByMaterial(pool.filter((q) => (q.module || "未分类") === "资料分析"));
          const matTypeCounts = { 文字型: 0, 表格型: 0, 图表型: 0, 综合型: 0 };
          zlGroups.forEach((g) => {
            const mt = g[0].materialType || "文字型";
            if (matTypeCounts[mt] !== undefined) matTypeCounts[mt]++;
          });
          MATERIAL_TYPES.forEach((mt) => {
            const pVal = Number(drawConfig.materialQuotas[mt]) || 0;
            const item = document.createElement("div");
            item.className = "chip-check";
            item.innerHTML = `<span>${mt} (${matTypeCounts[mt]}篇)</span><input type="number" min="0" style="width:48px;padding:2px 4px;border:1px solid var(--border-strong);border-radius:6px;" value="${pVal}" /><span>篇</span>`;
            item.querySelector("input").addEventListener("input", (e) => {
              drawConfig.materialQuotas[mt] = Math.max(0, Number(e.target.value) || 0);
              const totalP = MATERIAL_TYPES.reduce((s, t) => s + (Number(drawConfig.materialQuotas[t]) || 0), 0);
              drawConfig.quotas["资料分析"] = totalP * 5;
              renderDrawModalContent();
            });
            subWrap.appendChild(item);
          });
        } else if (modSubs.length) {
          modSubs.forEach((s) => {
            const sAvail = tree[m].subs[s].total;
            const sVal = (drawConfig.subQuotas[m] && Number(drawConfig.subQuotas[m][s])) || 0;
            const item = document.createElement("div");
            item.className = "chip-check";
            item.innerHTML = `<span>${escapeHtml(s)} (${sAvail})</span><input type="number" min="0" style="width:52px;padding:2px 4px;border:1px solid var(--border-strong);border-radius:6px;" value="${sVal}" />`;
            item.querySelector("input").addEventListener("input", (e) => {
              if (!drawConfig.subQuotas[m]) drawConfig.subQuotas[m] = {};
              drawConfig.subQuotas[m][s] = Math.max(0, Number(e.target.value) || 0);
              const subSum = Object.values(drawConfig.subQuotas[m]).reduce((a, b) => a + (Number(b) || 0), 0);
              if (subSum > 0) drawConfig.quotas[m] = subSum;
              renderDrawModalContent();
            });
            subWrap.appendChild(item);
          });
        }
        box.appendChild(row);
      });
      container.appendChild(box);
    }

    updateDrawSummaryHint(pool);
  }

  function updateDrawSummaryHint(pool) {
    let text = `当前年份与来源下共有 ${pool.length} 道可用题目`;
    if (drawConfig.mode === "proportion" && Number(drawConfig.quotas["资料分析"]) > 0) {
      const mq = drawConfig.materialQuotas || {};
      const parts = MATERIAL_TYPES.filter((t) => Number(mq[t]) > 0).map((t) => `${t.replace("型", "")}${mq[t]}篇`);
      if (parts.length) {
        text += ` ｜ 资料分析 ${drawConfig.quotas["资料分析"]}题（${parts.join(" · ")}）`;
      }
    }
    $("drawSummaryHint").textContent = text;
  }

  function executeDraw(startExamImmediately) {
    const pool = getYearFilteredPool();
    const donePool = drawConfig.source === "undone" && drawConfig.backfillDone ? getYearFilteredPool("done") : [];
    const seenIds = new Set();
    let result = [];
    let requestedTotal = 0;
    let undonePickedCount = 0;
    let backfillCount = 0;

    if (drawConfig.mode === "subType" || drawConfig.mode === "module") {
      const filterFn =
        drawConfig.mode === "subType"
          ? (q) => !drawConfig.selectedSubTypes.size || drawConfig.selectedSubTypes.has(`${q.module || "未分类"}||${q.subType || "未细分"}`)
          : (q) => !drawConfig.selectedModules.size || drawConfig.selectedModules.has(q.module || "未分类");

      const target = pool.filter(filterFn);
      requestedTotal = drawConfig.count > 0 ? drawConfig.count : target.length;
      const primary = pickQuestionsPreservingMaterials(target, drawConfig.count, drawConfig.order, seenIds);
      result.push(...primary);
      undonePickedCount = primary.length;

      if (drawConfig.source === "undone" && drawConfig.backfillDone && drawConfig.count > 0 && result.length < drawConfig.count) {
        const deficit = drawConfig.count - result.length;
        const extra = pickQuestionsPreservingMaterials(donePool.filter(filterFn), deficit, drawConfig.order, seenIds);
        result.push(...extra);
        backfillCount = extra.length;
      }
    } else {
      // 模式 C：按考试比例组卷（支持两级细分题型配额 + 资料分析4类材料均衡抽题 + 严格无放回）
      const mods = Object.keys(drawConfig.quotas).filter((m) => Number(drawConfig.quotas[m]) > 0);
      let zlShortfallMsg = "";
      mods.forEach((m) => {
        const quota = Number(drawConfig.quotas[m]);
        requestedTotal += quota;
        const modPool = pool.filter((q) => (q.module || "未分类") === m);
        const modDonePool = donePool.filter((q) => (q.module || "未分类") === m);

        if (m === "资料分析") {
          const { picked, shortfallTypes } = pickMaterialsBalanced(
            modPool,
            modDonePool,
            drawConfig.materialQuotas || {},
            quota,
            seenIds,
            drawConfig.source === "undone" && drawConfig.backfillDone
          );
          result.push(...picked);
          undonePickedCount += picked.length;
          if (shortfallTypes.length) {
            zlShortfallMsg = `（资料分析 ${shortfallTypes.join("/")} 余量不足，已自动从其他材料类型补足）`;
          }
          return;
        }

        const subQ = drawConfig.subQuotas[m] || {};
        const subEntries = Object.entries(subQ).filter(([, c]) => Number(c) > 0);

        let modPicked = 0;
        if (subEntries.length > 0) {
          subEntries.forEach(([s, sCount]) => {
            const c = Math.min(Number(sCount), Math.max(0, quota - modPicked));
            if (c <= 0) return;
            const p = pickQuestionsPreservingMaterials(modPool.filter((q) => (q.subType || "未细分") === s), c, "random", seenIds);
            result.push(...p);
            undonePickedCount += p.length;
            modPicked += p.length;
            if (drawConfig.source === "undone" && drawConfig.backfillDone && p.length < c) {
              const ex = pickQuestionsPreservingMaterials(modDonePool.filter((q) => (q.subType || "未细分") === s), c - p.length, "random", seenIds);
              result.push(...ex);
              backfillCount += ex.length;
              modPicked += ex.length;
            }
          });
        }

        // 若该模块仍有剩余配额，从该模块剩余题目中补抽
        if (modPicked < quota) {
          const remain = quota - modPicked;
          const p = pickQuestionsPreservingMaterials(modPool, remain, "random", seenIds);
          result.push(...p);
          undonePickedCount += p.length;
          modPicked += p.length;
          if (drawConfig.source === "undone" && drawConfig.backfillDone && modPicked < quota) {
            const ex = pickQuestionsPreservingMaterials(modDonePool, quota - modPicked, "random", seenIds);
            result.push(...ex);
            backfillCount += ex.length;
          }
        }
      });
    }

    if (!result.length) {
      showToast(drawConfig.source === "undone" ? "当前条件已无未做题！可开启补足或前往「题库管理 → 重置二刷」" : "当前条件下没有抽到题目，请放宽筛选条件");
      return;
    }

    // 默认按模块与细分题型归类排列（一材多题始终整组连续）
    if (drawConfig.order === "grouped") {
      result = sortGroupedByModuleAndSubType(result);
    }

    sessionIds = result.map((q) => q.id);
    currentSessionTitle =
      drawConfig.mode === "proportion"
        ? `按比例组卷（${sessionIds.length}题）`
        : drawConfig.mode === "module"
        ? `大模块综合刷（${sessionIds.length}题）`
        : `细分专项刷（${sessionIds.length}题）`;
    currentIndex = 0;
    sessionElapsedSec = 0;
    questionElapsedSec = 0;
    clearDraftSnapshot();
    $("drawModal").classList.add("hidden");
    switchView("practice", true);
    saveDraftSnapshot();

    if (startExamImmediately) {
      const mins = drawConfig.presetExamMinutes || 90;
      exam = {
        active: true,
        durationSec: mins * 60,
        remainingSec: mins * 60,
        startedAt: Date.now(),
        answers: {}
      };
      $("examBanner").classList.remove("hidden");
      updateExamProgress();
      updateExamTimerUI();
      renderCurrentQuestion();
      showToast(`已开启限时模考：共 ${sessionIds.length} 题，限时 ${mins} 分钟`);
      return;
    }

    if (drawConfig.source === "undone" && requestedTotal > 0 && undonePickedCount < requestedTotal) {
      if (drawConfig.backfillDone && backfillCount > 0) {
        showToast(`未做题仅剩 ${undonePickedCount} 道，已用 ${backfillCount} 道已做题补足，共 ${sessionIds.length} 道`);
      } else {
        showToast(`当前条件仅剩 ${undonePickedCount} 道未做题，已为你抽取这 ${undonePickedCount} 道`);
      }
    } else {
      showToast(`已成功抽取 ${sessionIds.length} 道题（已按题型归类排列）${typeof zlShortfallMsg !== "undefined" ? zlShortfallMsg : ""}`);
    }
  }

  // ==================== 限时模考 & 两级成绩单 ====================
  function openExamSetupModal() {
    $("reportModalTitle").textContent = "⏱ 开始限时模考";
    $("reportModalBody").innerHTML = `
      <p style="margin-top:0;">模考将使用当前队列中的 <strong>${sessionIds.length}</strong> 道题。交卷前可随时跳转、改选，到时自动交卷并生成两级成绩单。</p>
      <div class="toolbar-group" style="margin:14px 0;">
        <button class="btn exam-dur-btn active" data-min="15">15 分钟</button>
        <button class="btn exam-dur-btn" data-min="25">25 分钟</button>
        <button class="btn exam-dur-btn" data-min="40">40 分钟</button>
        <button class="btn exam-dur-btn" data-min="90">90 分钟</button>
      </div>
    `;
    let chosenMin = 15;
    $("reportModalBody").querySelectorAll(".exam-dur-btn").forEach((b) => {
      b.addEventListener("click", () => {
        $("reportModalBody").querySelectorAll(".exam-dur-btn").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        chosenMin = Number(b.dataset.min);
      });
    });

    $("reportModalFooter").innerHTML = `
      <button class="btn" id="btnExamCancelSetup">取消</button>
      <button class="btn btn-primary" id="btnExamStartNow">立即开始模考</button>
    `;
    $("btnExamCancelSetup").addEventListener("click", () => {
      $("reportModal").classList.add("hidden");
      prefs.mode = "submit";
      $("selMode").value = "submit";
      savePrefs();
    });
    $("btnExamStartNow").addEventListener("click", () => {
      if (!sessionIds.length) return showToast("当前没有可用题目");
      $("reportModal").classList.add("hidden");
      exam = {
        active: true,
        durationSec: chosenMin * 60,
        remainingSec: chosenMin * 60,
        startedAt: Date.now(),
        answers: {}
      };
      currentIndex = 0;
      $("examBanner").classList.remove("hidden");
      updateExamProgress();
      updateExamTimerUI();
      renderCurrentQuestion();
    });
    $("reportModal").classList.remove("hidden");
  }

  function updateExamProgress() {
    const answered = sessionIds.filter((id) => !!exam.answers[id]).length;
    $("examProgressText").textContent = `已选 ${answered} / ${sessionIds.length} 题`;
  }

  function updateExamTimerUI() {
    const el = $("examTimerText");
    el.textContent = formatMMSS(exam.remainingSec);
    el.classList.toggle("urgent", exam.remainingSec <= 120);
  }

  // 非模考「先选后交」模式一键交卷（批量批改所有未提交题目）
  async function submitAllPractice() {
    if (!sessionIds.length) return showToast("当前没有可提交的题目");
    const unsubmitted = sessionIds.filter((id) => !(recordsMap[id] && recordsMap[id].submitted));
    if (!unsubmitted.length) {
      showTwoLevelReport("📊 本组练习成绩单");
      return;
    }

    const unansweredCount = unsubmitted.filter((id) => !(recordsMap[id] && recordsMap[id].selected)).length;
    if (unansweredCount > 0) {
      const ok = confirm(`还有 ${unansweredCount} 道题未作答，确定现在交卷吗？`);
      if (!ok) return;
    }

    const updated = [];
    unsubmitted.forEach((qId) => {
      const q = getQuestionById(qId);
      if (!q) return;
      const rec = getRecord(qId);
      rec.submitted = true;
      rec.isCorrect = rec.selected === q.answer;
      if (!rec.timeSpentSec) rec.timeSpentSec = Math.max(1, Math.round(sessionElapsedSec / Math.max(1, sessionIds.length)));
      if (!rec.isCorrect) {
        rec.wrongCount = (rec.wrongCount || 0) + 1;
        rec.lastWrongAt = Date.now();
        rec.inWrongBook = true;
      }
      updated.push(rec);
    });

    if (updated.length) {
      await window.AppDB.putMany("records", updated);
    }
    await saveSessionRecord(currentSessionTitle || "先选后交练习", sessionIds, sessionElapsedSec);
    clearDraftSnapshot();
    renderCurrentQuestion();
    showTwoLevelReport("📊 本次交卷成绩单");
  }

  async function finishExam(autoSubmitted) {
    const updated = [];
    sessionIds.forEach((qId) => {
      const q = getQuestionById(qId);
      if (!q) return;
      const rec = getRecord(qId);
      rec.selected = exam.answers[qId] || "";
      rec.submitted = true;
      rec.isCorrect = rec.selected === q.answer;
      if (!rec.isCorrect) {
        rec.wrongCount = (rec.wrongCount || 0) + 1;
        rec.lastWrongAt = Date.now();
        rec.inWrongBook = true;
      }
      updated.push(rec);
    });
    if (updated.length) {
      await window.AppDB.putMany("records", updated);
    }
    const usedSec = Math.max(1, Math.round((Date.now() - exam.startedAt) / 1000));
    await saveSessionRecord(`限时模考：${currentSessionTitle || "模考卷"}`, sessionIds, usedSec);
    clearDraftSnapshot();

    exam.active = false;
    $("examBanner").classList.add("hidden");
    prefs.mode = "submit";
    $("selMode").value = "submit";
    savePrefs();
    renderCurrentQuestion();
    showTwoLevelReport(autoSubmitted ? "⏰ 时间到，已自动交卷" : "📊 模考两级成绩单");
  }

  function showTwoLevelReport(title) {
    const stats = {}; // module -> { total, correct, time, subs: { subType -> { total, correct, time } } }
    let total = 0;
    let correct = 0;
    const wrongIds = [];

    sessionIds.forEach((qId) => {
      const q = getQuestionById(qId);
      if (!q) return;
      const rec = getRecord(qId);
      total++;
      const m = q.module || "未分类";
      const s = q.subType || "未细分";
      if (!stats[m]) stats[m] = { total: 0, correct: 0, time: 0, subs: {} };
      if (!stats[m].subs[s]) stats[m].subs[s] = { total: 0, correct: 0, time: 0 };

      stats[m].total++;
      stats[m].subs[s].total++;
      const tSec = rec.timeSpentSec || 0;
      stats[m].time += tSec;
      stats[m].subs[s].time += tSec;

      if (rec.submitted && rec.isCorrect) {
        correct++;
        stats[m].correct++;
        stats[m].subs[s].correct++;
      } else if (rec.submitted && !rec.isCorrect) {
        wrongIds.push(qId);
      }
    });

    const rate = total ? Math.round((correct / total) * 100) : 0;
    const avgSec = total ? Math.round(sessionElapsedSec / total) : 0;

    let rowsHtml = "";
    Object.keys(stats).forEach((m) => {
      const ms = stats[m];
      const mRate = ms.total ? Math.round((ms.correct / ms.total) * 100) : 0;
      const mAvg = ms.total ? Math.round(ms.time / ms.total) : 0;
      rowsHtml += `<tr style="background:#f8fafc;font-weight:700;"><td>${escapeHtml(m)}（合计）</td><td>${ms.correct} / ${ms.total}</td><td>${mRate}%</td><td>${mAvg}秒</td></tr>`;
      Object.keys(ms.subs).forEach((s) => {
        const ss = ms.subs[s];
        const sRate = ss.total ? Math.round((ss.correct / ss.total) * 100) : 0;
        const sAvg = ss.total ? Math.round(ss.time / ss.total) : 0;
        rowsHtml += `<tr><td style="padding-left:22px;">└ ${escapeHtml(s)}</td><td>${ss.correct} / ${ss.total}</td><td>${sRate}%</td><td>${sAvg}秒</td></tr>`;
      });
    });

    $("reportModalTitle").textContent = title || "📊 本组练习成绩单";
    $("reportModalBody").innerHTML = `
      <div class="section-box">
        总正确率：<strong>${rate}%</strong>（答对 ${correct} / ${total} 题）｜总用时：<strong>${formatMMSS(sessionElapsedSec)}</strong>｜平均单题：<strong>${avgSec}秒</strong>
      </div>
      <table class="report-table">
        <thead><tr><th>大模块 / 细分题型</th><th>答对 / 总数</th><th>正确率</th><th>平均耗时</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;
    $("reportModalFooter").innerHTML = `
      ${wrongIds.length ? `<button class="btn btn-danger" id="btnRedoSessionWrong">重做本组错题 (${wrongIds.length})</button>` : ""}
      <button class="btn btn-warning" id="btnDrawSameAgain">按相同配置再抽一组</button>
      <button class="btn btn-primary" id="btnCloseReportDone">继续复盘</button>
    `;

    if (wrongIds.length) {
      $("btnRedoSessionWrong").addEventListener("click", () => {
        wrongIds.forEach((id) => {
          const r = getRecord(id);
          r.selected = "";
          r.submitted = false;
          r.isCorrect = false;
          persistRecord(id);
        });
        sessionIds = wrongIds;
        currentIndex = 0;
        questionElapsedSec = 0;
        $("reportModal").classList.add("hidden");
        renderCurrentQuestion();
      });
    }
    $("btnDrawSameAgain").addEventListener("click", () => {
      $("reportModal").classList.add("hidden");
      executeDraw();
    });
    $("btnCloseReportDone").addEventListener("click", () => $("reportModal").classList.add("hidden"));
    $("reportModal").classList.remove("hidden");
  }

  // ==================== 错题打印视图 ====================
  function renderPrintView() {
    const wrongList = questions
      .filter((q) => recordsMap[q.id] && recordsMap[q.id].inWrongBook)
      .sort((a, b) => (getRecord(b.id).wrongCount || 0) - (getRecord(a.id).wrongCount || 0));

    const container = $("printContent");
    if (!wrongList.length) {
      container.innerHTML = `<p style="color:var(--muted);text-align:center;padding:30px;">错题本目前为空，暂无可打印的错题。</p>`;
      return;
    }

    container.innerHTML =
      `<h2 style="margin:0 0 12px;">公考手写刷题本 · 错题复盘清单（共 ${wrongList.length} 题）</h2>` +
      wrongList
        .map((q, idx) => {
          const rec = getRecord(q.id);
          const opts = (q.options || []).map((o) => `<div style="margin:3px 0;">${escapeHtml(o.key)}. ${escapeHtml(o.text)}</div>`).join("");
          return `
            <div class="print-item">
              <div style="font-size:12px;color:#64748b;margin-bottom:4px;">
                第 ${idx + 1} 题 ｜ ${escapeHtml(q.module)} · ${escapeHtml(q.subType)} ${q.year ? `｜ ${q.year}年` : ""} ｜ 错 ${rec.wrongCount || 1} 次
              </div>
              ${q.materialText ? `<div style="background:#f8fafc;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:13px;"><strong>【共享材料】</strong><br/>${escapeHtml(q.materialText).replace(/\n/g, "<br/>")}</div>` : ""}
              <div style="font-weight:600;margin-bottom:6px;white-space:pre-wrap;">${escapeHtml(q.stem)}</div>
              ${opts}
              <div style="margin-top:8px;font-size:13px;color:#16a34a;"><strong>正确答案：${escapeHtml(q.answer)}</strong></div>
              <div style="margin-top:4px;font-size:13px;color:#334155;"><strong>解析：</strong>${escapeHtml(q.analysis)}</div>
              ${rec.note ? `<div style="margin-top:4px;font-size:13px;color:#b45309;"><strong>错因笔记：</strong>${escapeHtml(rec.note)}</div>` : ""}
            </div>
          `;
        })
        .join("");
  }

  // ==================== 视图切换 ====================
  function getWrongListByCategory() {
    const sortBy = $("selWrongSort").value || "count";
    let list = questions.filter((q) => recordsMap[q.id] && recordsMap[q.id].inWrongBook);
    if (wrongCategory !== "ALL") {
      list = list.filter((q) => normalizeWrongModuleName(q.module) === wrongCategory);
    }
    list.sort((a, b) => {
      const ra = getRecord(a.id);
      const rb = getRecord(b.id);
      if (sortBy === "count") return (rb.wrongCount || 0) - (ra.wrongCount || 0) || (rb.lastWrongAt || 0) - (ra.lastWrongAt || 0);
      return (rb.lastWrongAt || 0) - (ra.lastWrongAt || 0);
    });
    return list;
  }

  function rebuildViewSession() {
    if (currentView === "wrong") {
      const list = getWrongListByCategory();
      sessionIds = list.map((q) => q.id);
      currentIndex = 0;
    } else if (currentView === "fav") {
      sessionIds = questions.filter((q) => recordsMap[q.id] && recordsMap[q.id].fav).map((q) => q.id);
      currentIndex = 0;
    } else if (currentView === "practice" && !sessionIds.length) {
      sessionIds = questions.map((q) => q.id);
      currentIndex = 0;
    }
  }

  // ==================== 做题记录与全部已做题目视图 ====================
  function formatDateTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function renderHistorySessions() {
    const wrap = $("histTabSessions");
    if (!wrap) return;
    if (!sessionsList.length) {
      wrap.innerHTML = `<p style="color:var(--muted);text-align:center;padding:30px;">暂无交卷记录。完成一次「交卷（提交全部）」或「限时模考」后将自动保存在这里。</p>`;
      return;
    }
    wrap.innerHTML = `<div class="history-list"></div>`;
    const listEl = wrap.querySelector(".history-list");
    sessionsList.forEach((s) => {
      const item = document.createElement("div");
      item.className = "history-item";
      item.innerHTML = `
        <div>
          <strong>${escapeHtml(s.title || "刷题练习")}</strong>
          <div class="history-meta">${formatDateTime(s.createdAt)} ｜ 共 ${s.total || 0} 题 ｜ 答对 ${s.correct || 0} 题 ｜ 用时 ${formatMMSS(s.durationSec || 0)}</div>
        </div>
        <div class="toolbar-group">
          <span class="tag ${s.rate >= 70 ? "" : "tag-danger"}">正确率 ${s.rate || 0}%</span>
          <button class="btn btn-sm btn-primary">回看整套题</button>
        </div>
      `;
      item.addEventListener("click", () => {
        const validIds = (s.questionIds || []).filter((id) => !!getQuestionById(id));
        if (!validIds.length) return showToast("该记录对应的题目已不在当前题库中");
        sessionIds = validIds;
        currentSessionTitle = s.title || "历史回看";
        currentIndex = 0;
        switchView("practice", true);
        showToast(`正在回看「${s.title}」（含原选项、解析与笔迹）`);
      });
      listEl.appendChild(item);
    });
  }

  function renderHistoryDone() {
    const wrap = $("doneListContainer");
    if (!wrap) return;
    const modFilter = $("selDoneModule").value || "ALL";
    const resFilter = $("selDoneResult").value || "all";

    const doneQs = questions.filter((q) => {
      const r = recordsMap[q.id];
      if (!r || !r.submitted) return false;
      if (modFilter !== "ALL" && normalizeWrongModuleName(q.module) !== modFilter) return false;
      if (resFilter === "correct" && !r.isCorrect) return false;
      if (resFilter === "wrong" && r.isCorrect) return false;
      return true;
    });

    $("doneCountHint").textContent = `共 ${doneQs.length} 道已做题${doneQs.length > 200 ? "（当前展示前 200 道）" : ""}`;
    if (!doneQs.length) {
      wrap.innerHTML = `<p style="color:var(--muted);text-align:center;padding:30px;">当前筛选条件下暂无已做题目。</p>`;
      return;
    }

    wrap.innerHTML = `<div class="history-list"></div>`;
    const listEl = wrap.querySelector(".history-list");
    const displayList = doneQs.slice(0, 200);
    displayList.forEach((q, idx) => {
      const r = recordsMap[q.id];
      const stemPlain = String(q.stem || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").slice(0, 68);
      const item = document.createElement("div");
      item.className = "history-item";
      item.innerHTML = `
        <div style="flex:1;min-width:220px;">
          <div>
            <span class="tag">${escapeHtml(q.module)}</span>
            <span class="tag tag-sub">${escapeHtml(q.subType)}</span>
            <span class="tag ${r.isCorrect ? "" : "tag-danger"}">${r.isCorrect ? "✅ 做对" : "❌ 做错"}</span>
          </div>
          <div class="history-meta" style="color:var(--text);margin-top:6px;">${escapeHtml(stemPlain)}...</div>
          <div class="history-meta">我的选择：${escapeHtml(r.selected || "未选")} ｜ 正确答案：${escapeHtml(q.answer)}</div>
        </div>
        <button class="btn btn-sm">查看原题与笔迹</button>
      `;
      item.addEventListener("click", () => {
        sessionIds = doneQs.map((x) => x.id);
        currentSessionTitle = "已做题目回看";
        currentIndex = idx;
        switchView("practice", true);
      });
      listEl.appendChild(item);
    });
  }

  function switchView(view, keepSession) {
    currentView = view;
    document.querySelectorAll("[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === view));

    const isPrint = view === "print";
    const isHistory = view === "history";
    $("practiceWorkspace").classList.toggle("hidden", isPrint || isHistory);
    $("controlBar").classList.toggle("hidden", isPrint || isHistory);
    $("inkToolbar").classList.toggle("hidden", isPrint || isHistory);
    $("printView").classList.toggle("hidden", !isPrint);
    $("historyView").classList.toggle("hidden", !isHistory);
    $("selWrongModule").classList.add("hidden");
    $("selWrongSort").classList.toggle("hidden", view !== "wrong");
    $("wrongCategoryBar").classList.toggle("hidden", view !== "wrong");

    if (isPrint) {
      renderPrintView();
    } else if (isHistory) {
      renderHistorySessions();
      renderHistoryDone();
    } else {
      if (!keepSession) rebuildViewSession();
      renderCurrentQuestion();
    }
  }

  // 图片压缩转 Base64
  function compressImageToBase64(file, maxWidth = 1000, quality = 0.8) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const scale = Math.min(1, maxWidth / (img.width || 1));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", quality));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function downloadJsonFile(filename, dataObj) {
    const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ==================== 事件绑定 ====================
  function bindEvents() {
    document.querySelectorAll("[data-view]").forEach((b) => {
      b.addEventListener("click", () => switchView(b.dataset.view, false));
    });

    // 3 套阅读主题一键切换
    document.querySelectorAll("[data-theme-btn]").forEach((btn) => {
      btn.addEventListener("click", () => {
        prefs.theme = btn.dataset.themeBtn;
        savePrefs();
        applyPrefsUI();
      });
    });

    // 专注模式开关
    $("btnFocusMode").addEventListener("click", () => {
      prefs.focusMode = !prefs.focusMode;
      savePrefs();
      applyPrefsUI();
      showToast(prefs.focusMode ? "已开启专注模式（隐藏次要信息）" : "已退出专注模式");
    });

    // 画笔工具栏
    document.querySelectorAll("[data-tool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentTool = btn.dataset.tool;
        document.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("active", b === btn));
        syncCanvasModes();
      });
    });

    $("selPenWidth").addEventListener("change", (e) => {
      prefs.penWidth = Number(e.target.value) || 2.2;
      savePrefs();
    });

    $("chkPencilOnly").addEventListener("change", (e) => {
      prefs.pencilOnly = e.target.checked;
      $("pencilToggleLabel").classList.toggle("on", prefs.pencilOnly);
      savePrefs();
      syncCanvasModes();
      showToast(prefs.pencilOnly ? "已开启「仅笔绘制」：手指可流畅滑屏，Apple Pencil 直接画" : "已关闭「仅笔绘制」");
    });

    $("btnUndoStem").addEventListener("click", () => stemCanvasEngine && stemCanvasEngine.undo());
    $("btnClearStem").addEventListener("click", () => stemCanvasEngine && stemCanvasEngine.clear());
    $("btnUndoMat").addEventListener("click", () => materialCanvasEngine && materialCanvasEngine.undo());
    $("btnClearMat").addEventListener("click", () => materialCanvasEngine && materialCanvasEngine.clear());

    // 演草板
    $("btnToggleScratchpad").addEventListener("click", () => {
      const hidden = $("scratchpadPanel").classList.toggle("hidden");
      $("btnToggleScratchpad").classList.toggle("active", !hidden);
      if (!hidden) {
        requestAnimationFrame(() => {
          scratchpadEngine.resize();
          stemCanvasEngine.resize();
          materialCanvasEngine.resize();
        });
      }
    });
    $("btnCloseScratch").addEventListener("click", () => {
      $("scratchpadPanel").classList.add("hidden");
      $("btnToggleScratchpad").classList.remove("active");
    });
    $("btnUndoScratch").addEventListener("click", () => scratchpadEngine && scratchpadEngine.undo());
    $("btnClearScratch").addEventListener("click", () => scratchpadEngine && scratchpadEngine.clear());

    // 答题卡
    $("btnToggleSheet").addEventListener("click", () => {
      const hidden = $("answerSheet").classList.toggle("hidden");
      $("btnToggleSheet").classList.toggle("active", !hidden);
    });

    // 答题模式与错题排序
    $("selMode").addEventListener("change", (e) => {
      const val = e.target.value;
      if (val === "exam") {
        openExamSetupModal();
      } else {
        exam.active = false;
        $("examBanner").classList.add("hidden");
        prefs.mode = val;
        savePrefs();
        renderCurrentQuestion();
      }
    });
    $("selWrongModule").addEventListener("change", () => {
      rebuildViewSession();
      renderCurrentQuestion();
    });
    $("selWrongSort").addEventListener("change", () => {
      rebuildViewSession();
      renderCurrentQuestion();
    });

    // 重刷当前大类全部错题（保留原题干笔迹、错题记录与笔记，仅重置作答状态）
    $("btnRedoWrongCategory").addEventListener("click", async () => {
      const list = getWrongListByCategory();
      if (!list.length) return showToast("当前大类暂无错题");
      const updated = [];
      list.forEach((q) => {
        const rec = getRecord(q.id);
        rec.selected = "";
        rec.submitted = false;
        rec.isCorrect = false;
        updated.push(rec);
      });
      await window.AppDB.putMany("records", updated);
      sessionIds = list.map((q) => q.id);
      currentIndex = 0;
      sessionElapsedSec = 0;
      questionElapsedSec = 0;
      renderCurrentQuestion();
      const label = wrongCategory === "ALL" ? "全部" : wrongCategory;
      showToast(`已开启「${label}」共 ${list.length} 道错题重刷（保留原笔迹，可点清空笔迹重做）`);
    });

    // 字号与行距
    document.querySelectorAll("[data-fontsize]").forEach((btn) => {
      btn.addEventListener("click", () => {
        prefs.fontSize = Number(btn.dataset.fontsize);
        savePrefs();
        applyPrefsUI();
      });
    });
    $("selLineHeight").addEventListener("change", (e) => {
      prefs.lineHeight = e.target.value;
      savePrefs();
      applyPrefsUI();
    });

    // 题目导航与提交
    $("btnPrev").addEventListener("click", () => {
      if (currentIndex > 0) {
        currentIndex--;
        questionElapsedSec = 0;
        saveDraftSnapshot();
        renderCurrentQuestion();
      }
    });
    $("btnNext").addEventListener("click", () => {
      if (currentIndex < sessionIds.length - 1) {
        currentIndex++;
        questionElapsedSec = 0;
        saveDraftSnapshot();
        renderCurrentQuestion();
      }
    });

    // 非模考「先选后交」一键交卷按钮（顶部与答题卡底部）
    $("btnSubmitAllTop").addEventListener("click", submitAllPractice);
    $("btnSubmitAllSheet").addEventListener("click", submitAllPractice);

    // 未交卷草稿断点续刷按钮
    $("btnResumeDraft").addEventListener("click", resumeDraftSnapshot);
    $("btnDiscardDraft").addEventListener("click", () => {
      clearDraftSnapshot();
      showToast("已放弃上次未交卷草稿");
    });

    // 做题记录视图内标签切换与筛选
    document.querySelectorAll("[data-histtab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.histtab;
        document.querySelectorAll("[data-histtab]").forEach((b) => b.classList.toggle("active", b === btn));
        $("histTabSessions").classList.toggle("hidden", tab !== "sessions");
        $("histTabDone").classList.toggle("hidden", tab !== "done");
        if (tab === "sessions") renderHistorySessions();
        else renderHistoryDone();
      });
    });
    $("selDoneModule").addEventListener("change", renderHistoryDone);
    $("selDoneResult").addEventListener("change", renderHistoryDone);
    $("btnBackFromHistory").addEventListener("click", () => switchView("practice", true));
    $("btnConfirmSubmit").addEventListener("click", () => {
      const q = getCurrentQuestion();
      if (!q) return;
      const rec = getRecord(q.id);
      if (!rec.selected) return;
      gradeQuestion(q, rec);
    });
    $("btnRedoQuestion").addEventListener("click", () => {
      const q = getCurrentQuestion();
      if (!q) return;
      const rec = getRecord(q.id);
      rec.selected = "";
      rec.submitted = false;
      rec.isCorrect = false;
      questionElapsedSec = 0;
      persistRecord(q.id);
      renderCurrentQuestion();
      showToast("已重置本题（保留勾画笔迹）");
    });
    $("btnClearAndRedo").addEventListener("click", () => {
      const q = getCurrentQuestion();
      if (!q) return;
      const rec = getRecord(q.id);
      rec.selected = "";
      rec.submitted = false;
      rec.isCorrect = false;
      questionElapsedSec = 0;
      persistRecord(q.id);
      if (stemCanvasEngine) stemCanvasEngine.clear();
      renderCurrentQuestion();
      showToast("已清空本题笔迹并重置作答");
    });
    $("btnMarkMastered").addEventListener("click", () => {
      const q = getCurrentQuestion();
      if (!q) return;
      const rec = getRecord(q.id);
      rec.inWrongBook = false;
      persistRecord(q.id);
      showToast("已移出错题本");
      if (currentView === "wrong") rebuildViewSession();
      renderCurrentQuestion();
    });
    $("btnToggleFav").addEventListener("click", () => {
      const q = getCurrentQuestion();
      if (!q) return;
      const rec = getRecord(q.id);
      rec.fav = !rec.fav;
      persistRecord(q.id);
      if (currentView === "fav" && !rec.fav) rebuildViewSession();
      renderCurrentQuestion();
    });
    $("noteTextarea").addEventListener("input", (e) => {
      const q = getCurrentQuestion();
      if (!q) return;
      getRecord(q.id).note = e.target.value;
      persistRecord(q.id);
    });

    // 成绩单与模考按钮
    $("btnShowReport").addEventListener("click", () => showTwoLevelReport("📊 本组练习成绩单"));
    $("btnSubmitExam").addEventListener("click", () => finishExam(false));
    $("btnCancelExam").addEventListener("click", () => {
      exam.active = false;
      $("examBanner").classList.add("hidden");
      prefs.mode = "submit";
      $("selMode").value = "submit";
      renderCurrentQuestion();
    });
    $("btnCloseReportModal").addEventListener("click", () => $("reportModal").classList.add("hidden"));

    // 打印与空状态
    $("btnDoPrint").addEventListener("click", () => window.print());
    $("btnExitPrint").addEventListener("click", () => switchView("practice", true));
    $("btnEmptyReset").addEventListener("click", () => {
      sessionIds = questions.map((q) => q.id);
      currentIndex = 0;
      switchView("practice", true);
    });

    // ==================== 抽题 / 组卷弹窗事件 ====================
    $("btnOpenDraw").addEventListener("click", () => {
      renderDrawModalContent();
      $("drawModal").classList.remove("hidden");
    });
    $("btnCloseDraw").addEventListener("click", () => $("drawModal").classList.add("hidden"));
    $("btnCancelDraw").addEventListener("click", () => $("drawModal").classList.add("hidden"));
    $("btnStartDraw").addEventListener("click", () => executeDraw(false));
    $("btnStartDrawExam").addEventListener("click", () => executeDraw(true));

    document.querySelectorAll("[data-drawmode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        drawConfig.mode = btn.dataset.drawmode;
        document.querySelectorAll("[data-drawmode]").forEach((b) => b.classList.toggle("active", b === btn));
        renderDrawModalContent();
      });
    });

    document.querySelectorAll("[data-yearpreset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        drawConfig.yearPreset = btn.dataset.yearpreset;
        document.querySelectorAll("[data-yearpreset]").forEach((b) => b.classList.toggle("active", b === btn));
        $("yearRangeBox").classList.toggle("hidden", drawConfig.yearPreset !== "range");
        $("yearPickBox").classList.toggle("hidden", drawConfig.yearPreset !== "pick");
        renderDrawModalContent();
      });
    });

    $("chkIncludeNoYear").addEventListener("change", (e) => {
      drawConfig.includeNoYear = e.target.checked;
      renderDrawModalContent();
    });
    $("inpYearFrom").addEventListener("input", (e) => {
      drawConfig.yearFrom = e.target.value;
      renderDrawModalContent();
    });
    $("inpYearTo").addEventListener("input", (e) => {
      drawConfig.yearTo = e.target.value;
      renderDrawModalContent();
    });

    document.querySelectorAll('input[name="drawSource"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        drawConfig.source = e.target.value;
        $("backfillWrap").classList.toggle("hidden", drawConfig.source !== "undone");
        renderDrawModalContent();
      });
    });

    $("chkBackfillDone").addEventListener("change", (e) => {
      drawConfig.backfillDone = e.target.checked;
    });

    document.querySelectorAll("[data-count]").forEach((btn) => {
      btn.addEventListener("click", () => {
        drawConfig.count = Number(btn.dataset.count);
        $("inpCustomCount").value = "";
        document.querySelectorAll("[data-count]").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    $("inpCustomCount").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (v > 0) {
        drawConfig.count = v;
        document.querySelectorAll("[data-count]").forEach((b) => b.classList.remove("active"));
      }
    });
    document.querySelectorAll('input[name="drawOrder"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        drawConfig.order = e.target.value;
      });
    });

    // ==================== 题库 / 导入 / 手动新增 / 备份 / 重置二刷弹窗 ====================
    function populateResetSelectors() {
      const modSel = $("selResetModule");
      const mods = Array.from(new Set(questions.map((q) => q.module || "未分类")));
      modSel.innerHTML = `<option value="ALL">全部题库（共 ${questions.length} 题）</option>`;
      mods.forEach((m) => {
        const cnt = questions.filter((q) => (q.module || "未分类") === m).length;
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = `${m}（${cnt} 题）`;
        modSel.appendChild(opt);
      });
      populateResetSubTypes();
    }

    function populateResetSubTypes() {
      const modVal = $("selResetModule").value;
      const subSel = $("selResetSubType");
      subSel.innerHTML = `<option value="ALL">全部细分题型</option>`;
      if (modVal === "ALL") return;
      const subs = Array.from(
        new Set(questions.filter((q) => (q.module || "未分类") === modVal).map((q) => q.subType || "未细分"))
      );
      subs.forEach((s) => {
        const opt = document.createElement("option");
        opt.value = s;
        opt.textContent = s;
        subSel.appendChild(opt);
      });
    }

    $("selResetModule").addEventListener("change", populateResetSubTypes);

    $("btnResetProgress").addEventListener("click", async () => {
      const modVal = $("selResetModule").value;
      const subVal = $("selResetSubType").value;
      const targets = questions.filter((q) => {
        if (modVal !== "ALL" && (q.module || "未分类") !== modVal) return false;
        if (modVal !== "ALL" && subVal !== "ALL" && (q.subType || "未细分") !== subVal) return false;
        return true;
      });
      let resetCount = 0;
      const updatedRecords = [];
      targets.forEach((q) => {
        const rec = recordsMap[q.id];
        if (rec && (rec.submitted || rec.selected)) {
          rec.selected = "";
          rec.submitted = false;
          rec.isCorrect = false;
          updatedRecords.push(rec);
          resetCount++;
        }
      });
      if (updatedRecords.length) {
        await window.AppDB.putMany("records", updatedRecords);
      }
      renderCurrentQuestion();
      showToast(`已重置 ${resetCount} 道题为「未做」状态（错题本、笔记与笔迹均已保留）`);
    });

    $("btnOpenBank").addEventListener("click", () => {
      populateResetSelectors();
      $("bankModal").classList.remove("hidden");
    });
    $("btnCloseBank").addEventListener("click", () => $("bankModal").classList.add("hidden"));

    document.querySelectorAll("[data-banktab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.banktab;
        document.querySelectorAll("[data-banktab]").forEach((b) => b.classList.toggle("active", b === btn));
        $("bankTabJson").classList.toggle("hidden", tab !== "json");
        $("bankTabManual").classList.toggle("hidden", tab !== "manual");
        $("bankTabBackup").classList.toggle("hidden", tab !== "backup");
        $("bankTabReset").classList.toggle("hidden", tab !== "reset");
        if (tab === "reset") populateResetSelectors();
      });
    });

    // 一键加载内置真题库（按分片清单 bank_manifest.json 逐个加载并分批写入 IndexedDB）
    $("btnLoadBuiltinBank").addEventListener("click", async () => {
      const btn = $("btnLoadBuiltinBank");
      const statusEl = $("builtinLoadStatus");
      btn.disabled = true;
      statusEl.textContent = "正在读取内置真题库清单 bank_manifest.json...";
      try {
        const mResp = await fetch("./bank_manifest.json");
        if (!mResp.ok) throw new Error("HTTP " + mResp.status);
        const manifest = await mResp.json();
        const files = Array.isArray(manifest.files) ? manifest.files : [];
        if (!files.length) throw new Error("题库清单为空");

        await window.AppDB.clearStore("questions");
        const allLoaded = [];
        const expectedTotal = manifest.total || 0;
        const BATCH = 500;

        for (let fIdx = 0; fIdx < files.length; fIdx++) {
          const fname = files[fIdx];
          statusEl.textContent = `正在下载分片 ${fIdx + 1} / ${files.length}（${fname}）...`;
          const resp = await fetch("./" + fname);
          if (!resp.ok) throw new Error(`下载 ${fname} 失败: HTTP ${resp.status}`);
          const rawList = await resp.json();
          if (!Array.isArray(rawList)) continue;

          const normalized = rawList
            .map((q, i) => window.QuestionUtils.normalizeQuestion(q, allLoaded.length + i))
            .filter((q) => q && q.stem && q.options.length);

          for (let i = 0; i < normalized.length; i += BATCH) {
            const chunk = normalized.slice(i, i + BATCH);
            await window.AppDB.putMany("questions", chunk);
            allLoaded.push(...chunk);
            const pct = expectedTotal ? Math.min(100, Math.round((allLoaded.length / expectedTotal) * 100)) : 0;
            statusEl.textContent = `分片 ${fIdx + 1}/${files.length} 写入中：已入库 ${allLoaded.length}${expectedTotal ? " / " + expectedTotal : ""} 题 (${pct}%)...`;
            await new Promise((r) => setTimeout(r, 0));
          }
        }

        if (!allLoaded.length) throw new Error("未加载到有效题目");
        window.QuestionUtils.assignMaterialTypesForBank(allLoaded);
        questions = allLoaded;
        sessionIds = questions.map((q) => q.id);
        currentIndex = 0;
        statusEl.textContent = `✅ 加载完成！共写入 ${questions.length} 道内置真题。`;
        $("bankModal").classList.add("hidden");
        renderCurrentQuestion();
        showToast(`成功加载 ${questions.length} 道内置真题`);
      } catch (err) {
        console.error(err);
        statusEl.textContent = "❌ 加载失败：请确保通过 Netlify 网址访问（直接双击本地文件时浏览器会拦截 fetch）。";
        showToast("加载内置真题库失败");
      } finally {
        btn.disabled = false;
      }
    });

    $("btnFillTemplate").addEventListener("click", () => {
      $("jsonImportTextarea").value = window.JSON_IMPORT_TEMPLATE || "";
      showToast("已填入标准 JSON 模板（含 year 字段）");
    });

    $("btnUploadJson").addEventListener("click", () => $("fileJsonInput").click());
    $("fileJsonInput").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        $("jsonImportTextarea").value = String(reader.result || "");
        showToast("已读取 JSON 文件，请点击追加或覆盖导入");
      };
      reader.readAsText(file, "utf-8");
    });

    async function handleJsonImport(mode) {
      let parsed;
      try {
        parsed = JSON.parse($("jsonImportTextarea").value);
      } catch (_) {
        return showToast("JSON 格式错误，请检查引号与括号");
      }
      const rawList = Array.isArray(parsed) ? parsed : Array.isArray(parsed.questions) ? parsed.questions : [];
      const normalized = rawList.map((q, i) => window.QuestionUtils.normalizeQuestion(q, i)).filter((q) => q && q.stem && q.options.length);
      if (!normalized.length) return showToast("未解析到有效题目");

      if (mode === "overwrite") {
        await window.AppDB.clearStore("questions");
        questions = normalized;
        await window.AppDB.putMany("questions", questions);
      } else {
        const existingMap = new Map(questions.map((q) => [q.id, q]));
        normalized.forEach((q) => existingMap.set(q.id, q));
        questions = Array.from(existingMap.values());
        await window.AppDB.putMany("questions", normalized);
      }

      sessionIds = questions.map((q) => q.id);
      currentIndex = 0;
      $("bankModal").classList.add("hidden");
      renderCurrentQuestion();
      showToast(`成功${mode === "overwrite" ? "覆盖" : "追加"}导入 ${normalized.length} 道题（已存入 IndexedDB）`);
    }

    $("btnImportAppend").addEventListener("click", () => handleJsonImport("append"));
    $("btnImportOverwrite").addEventListener("click", () => handleJsonImport("overwrite"));

    $("btnRestoreDefault").addEventListener("click", async () => {
      await window.AppDB.clearStore("questions");
      questions = window.DEFAULT_QUESTIONS.map((q, i) => window.QuestionUtils.normalizeQuestion(q, i));
      await window.AppDB.putMany("questions", questions);
      sessionIds = questions.map((q) => q.id);
      currentIndex = 0;
      $("bankModal").classList.add("hidden");
      renderCurrentQuestion();
      showToast("已恢复默认 10 道示例题");
    });

    // 手动新增带图题目
    $("btnPickManualImg").addEventListener("click", () => $("fileManualImg").click());
    $("fileManualImg").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      try {
        manualImageBase64 = await compressImageToBase64(file);
        $("manualImgStatus").textContent = "已压缩并就绪 (" + Math.round(manualImageBase64.length / 1024) + " KB)";
      } catch (_) {
        showToast("图片压缩失败");
      }
    });

    $("btnSaveManualQuestion").addEventListener("click", async () => {
      const stem = $("mStem").value.trim();
      const optA = $("mOptA").value.trim();
      const optB = $("mOptB").value.trim();
      if (!stem || !optA || !optB) return showToast("请至少填写题干与选项 A、B");

      const opts = [
        { key: "A", text: optA },
        { key: "B", text: optB }
      ];
      if ($("mOptC").value.trim()) opts.push({ key: "C", text: $("mOptC").value.trim() });
      if ($("mOptD").value.trim()) opts.push({ key: "D", text: $("mOptD").value.trim() });

      const newQ = window.QuestionUtils.normalizeQuestion({
        id: "manual_" + Date.now(),
        module: $("mModule").value.trim() || "未分类",
        subType: $("mSubType").value.trim() || "未细分",
        source: $("mSource").value.trim(),
        year: $("mYear").value ? Number($("mYear").value) : undefined,
        stem,
        stemImages: manualImageBase64 ? [manualImageBase64] : [],
        options: opts,
        answer: $("mAnswer").value,
        analysis: $("mAnalysis").value.trim() || "暂无解析。"
      });

      questions.push(newQ);
      await window.AppDB.put("questions", newQ);
      sessionIds.push(newQ.id);
      currentIndex = sessionIds.length - 1;
      manualImageBase64 = "";
      $("manualImgStatus").textContent = "未选择图片";
      $("mStem").value = "";
      $("mOptA").value = "";
      $("mOptB").value = "";
      $("mOptC").value = "";
      $("mOptD").value = "";
      $("bankModal").classList.add("hidden");
      renderCurrentQuestion();
      showToast("已新增题目并保存到 IndexedDB");
    });

    // 完整备份导出与导入
    $("btnExportBackup").addEventListener("click", async () => {
      const payload = await window.AppDB.exportAll();
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadJsonFile(`gongkao-shuati-backup-${dateStr}.json`, payload);
      showToast("完整备份已开始下载");
    });

    $("btnImportBackup").addEventListener("click", () => $("fileBackupInput").click());
    $("fileBackupInput").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const parsed = JSON.parse(String(reader.result || ""));
          if (!Array.isArray(parsed.questions)) return showToast("备份文件格式不正确");
          await window.AppDB.importAll(parsed);
          await loadAllFromDB();
          scratchpadEngine.setStrokes(strokesMap["scratchpad"] || []);
          sessionIds = questions.map((q) => q.id);
          currentIndex = 0;
          $("bankModal").classList.add("hidden");
          renderCurrentQuestion();
          showToast("已成功恢复全部题库、进度、错题与笔迹");
        } catch (_) {
          showToast("备份文件解析失败");
        }
      };
      reader.readAsText(file, "utf-8");
    });

    window.addEventListener("resize", () => {
      if (stemCanvasEngine) stemCanvasEngine.resize();
      if (materialCanvasEngine) materialCanvasEngine.resize();
      if (scratchpadEngine) scratchpadEngine.resize();
    });
  }

  async function init() {
    try {
      await loadAllFromDB();
    } catch (err) {
      console.error(err);
      questions = window.DEFAULT_QUESTIONS.map((q, i) => window.QuestionUtils.normalizeQuestion(q, i));
      showToast("IndexedDB 初始化异常，已降级为内存模式");
    }
    sessionIds = questions.map((q) => q.id);
    initCanvases();
    applyPrefsUI();
    bindEvents();
    renderCurrentQuestion();
    checkAndShowDraftBanner();
    startTickTimer();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
