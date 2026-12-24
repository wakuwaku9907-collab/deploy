// 统一题库数据结构、年份自动识别、向下兼容转换与 10 道内置示例题
(function () {
  // 图形推理内置 SVG 示例图（纯本地离线可用）
  const GRAPH_REASONING_SVG =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="140" viewBox="0 0 560 140">
        <rect width="560" height="140" fill="#f8fafc" rx="10"/>
        <g stroke="#334155" stroke-width="2" fill="none">
          <rect x="20" y="25" width="90" height="90" rx="6" fill="#fff"/>
          <circle cx="65" cy="70" r="24" stroke="#2563eb"/>
          <line x1="65" y1="46" x2="65" y2="94" stroke="#2563eb"/>
          <rect x="130" y="25" width="90" height="90" rx="6" fill="#fff"/>
          <circle cx="175" cy="70" r="24" stroke="#2563eb"/>
          <line x1="151" y1="70" x2="199" y2="70" stroke="#2563eb"/>
          <line x1="175" y1="46" x2="175" y2="94" stroke="#2563eb"/>
          <rect x="240" y="25" width="90" height="90" rx="6" fill="#fff"/>
          <polygon points="285,42 312,92 258,92" stroke="#2563eb"/>
          <line x1="285" y1="42" x2="285" y2="92" stroke="#2563eb"/>
          <rect x="350" y="25" width="90" height="90" rx="6" fill="#fff"/>
          <rect x="373" y="48" width="44" height="44" stroke="#2563eb"/>
          <line x1="373" y1="48" x2="417" y2="92" stroke="#2563eb"/>
          <line x1="417" y1="48" x2="373" y2="92" stroke="#2563eb"/>
          <rect x="460" y="25" width="80" height="90" rx="6" fill="#eff6ff" stroke="#2563eb" stroke-dasharray="5,4"/>
          <text x="500" y="78" text-anchor="middle" font-family="sans-serif" font-size="28" font-weight="700" fill="#2563eb" stroke="none">?</text>
        </g>
      </svg>`
    );

  // 资料分析内置统计图 SVG
  const DATA_CHART_SVG =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="620" height="230" viewBox="0 0 620 230">
        <rect width="620" height="230" fill="#f8fafc" rx="10"/>
        <text x="310" y="26" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#1e293b">2024年某省数字经济核心产业各门类营收（亿元）</text>
        <line x1="55" y1="185" x2="585" y2="185" stroke="#94a3b8" stroke-width="1.5"/>
        <line x1="55" y1="45" x2="55" y2="185" stroke="#94a3b8" stroke-width="1.5"/>
        <rect x="90" y="62" width="74" height="123" fill="#3b82f6" rx="5"/>
        <text x="127" y="55" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#1d4ed8">7680</text>
        <text x="127" y="206" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#334155">产品制造</text>
        <rect x="215" y="85" width="74" height="100" fill="#10b981" rx="5"/>
        <text x="252" y="78" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#047857">6240</text>
        <text x="252" y="206" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#334155">技术应用</text>
        <rect x="340" y="135" width="74" height="50" fill="#f59e0b" rx="5"/>
        <text x="377" y="128" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#b45309">3150</text>
        <text x="377" y="206" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#334155">要素驱动</text>
        <rect x="465" y="163" width="74" height="22" fill="#8b5cf6" rx="5"/>
        <text x="502" y="156" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#6d28d9">1350</text>
        <text x="502" y="206" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#334155">产品服务</text>
      </svg>`
    );

  const SHARED_MAT_TEXT =
    "2024年，某省数字经济核心产业实现营业收入18420亿元，比上年增长12.5%，增速较上年同期提高1.8个百分点。其中，数字产品制造业实现营业收入7680亿元，同比增长10.2%；数字技术应用业实现营业收入6240亿元，同比增长15.6%；数字要素驱动业实现营业收入3150亿元，同比增长14.0%；数字产品服务业实现营业收入1350亿元，同比增长8.4%。\n\n从利润来看，2024年全省数字经济核心产业实现利润总额1650亿元，同比增长11.0%。其中，研发费用投入达1420亿元，占营业收入的比重比上年提高0.4个百分点。";

  // 从 source 中自动提取 4 位年份
  function extractYear(rawYear, source) {
    if (typeof rawYear === "number" && rawYear >= 1990 && rawYear <= 2099) {
      return Math.floor(rawYear);
    }
    if (typeof rawYear === "string" && /^\d{4}$/.test(rawYear.trim())) {
      const y = Number(rawYear.trim());
      if (y >= 1990 && y <= 2099) return y;
    }
    if (typeof source === "string") {
      const m = source.match(/(19|20)\d{2}/);
      if (m) return Number(m[0]);
    }
    return null; // 未标注年份
  }

  // 自动识别资料分析材料类型：文字型 / 表格型 / 图表型 / 综合型
  // 说明：本套真题库中的表格均以图片形式存在，因此结合材料正文与同组小题题干/解析关键词精准判定
  function classifyMaterialGroup(qs) {
    if (!qs || !qs.length) return "文字型";
    const q0 = qs[0];
    const text = String(q0.materialText || "");
    const clean = text.replace(/<[^>]+>/g, "").replace(/\s+/g, "");
    const hasImgs = Array.isArray(q0.materialImages) && q0.materialImages.length > 0;
    const hasTableSyntax = /\|---|\<table/i.test(text);

    if (!hasTableSyntax && !hasImgs) return "文字型";

    const allQA = qs.map((q) => `${q.stem || ""} ${q.analysis || ""}`).join(" ");
    const combined = `${clean} ${allQA}`;
    const hasTableKw = /(表格|统计表|下表|如下表|见表|表\s*[1一二]|表中|表所示)/.test(combined);
    const hasChartKw = /(统计图|柱状图|折线图|饼图|条形图|趋势图|下图|如下图|见图|图\s*[1一二]|图中|图所示|图形材料)/.test(combined);

    const isLongDataText = clean.length > 320;
    // 同时包含“表+图”，或大段独立数据文字(>320字)+图/表 -> 综合型
    if ((hasTableKw && hasChartKw) || (isLongDataText && (hasImgs || hasTableSyntax))) {
      return "综合型";
    }
    if (hasTableSyntax || hasTableKw) {
      return "表格型";
    }
    return "图表型";
  }

  function classifyMaterialType(raw, materialText, materialImages) {
    return classifyMaterialGroup([
      {
        materialText: materialText !== undefined ? materialText : raw.materialText,
        materialImages: materialImages !== undefined ? materialImages : raw.materialImages,
        stem: raw.stem,
        analysis: raw.analysis
      }
    ]);
  }

  // 对整套题库按 materialId 整组实时归类 materialType（无需修改 JSON 文件）
  function assignMaterialTypesForBank(questionList) {
    const groups = new Map();
    (questionList || []).forEach((q) => {
      if (q && q.materialId) {
        if (!groups.has(q.materialId)) groups.set(q.materialId, []);
        groups.get(q.materialId).push(q);
      }
    });
    groups.forEach((qs) => {
      const mt = classifyMaterialGroup(qs);
      qs.forEach((q) => {
        q.materialType = mt;
      });
    });
    return questionList;
  }

  // 标准化题目对象（向下兼容旧 category、字符串 options 等）
  function normalizeQuestion(raw, fallbackIdx = 0) {
    if (!raw || typeof raw !== "object") return null;
    const letters = ["A", "B", "C", "D", "E", "F"];

    const id = raw.id ? String(raw.id) : `q_${Date.now()}_${fallbackIdx}_${Math.floor(Math.random() * 1000)}`;
    const moduleName = raw.module
      ? String(raw.module).trim()
      : raw.category
      ? String(raw.category).trim()
      : raw.type
      ? String(raw.type).trim()
      : "未分类";
    const subType = raw.subType ? String(raw.subType).trim() : "未细分";
    const source = raw.source ? String(raw.source).trim() : "";
    const year = extractYear(raw.year, source);

    let options = [];
    if (Array.isArray(raw.options)) {
      options = raw.options.map((opt, idx) => {
        if (typeof opt === "string") {
          const m = opt.match(/^([A-F])[\.、\s]+(.*)$/i);
          return {
            key: m ? m[1].toUpperCase() : letters[idx] || String(idx + 1),
            text: m ? m[2] : opt,
            image: ""
          };
        }
        return {
          key: (opt && opt.key ? String(opt.key) : letters[idx] || String(idx + 1)).toUpperCase(),
          text: opt && opt.text ? String(opt.text) : "",
          image: opt && opt.image ? String(opt.image) : ""
        };
      });
    }

    const stemImages = Array.isArray(raw.stemImages)
      ? raw.stemImages.filter(Boolean)
      : raw.image
      ? [String(raw.image)]
      : [];

    const materialImages = Array.isArray(raw.materialImages) ? raw.materialImages.filter(Boolean) : [];
    const materialId = raw.materialId ? String(raw.materialId).trim() : "";
    const materialText = raw.materialText ? String(raw.materialText) : "";
    const materialType = materialId ? classifyMaterialType(raw, materialText, materialImages) : "";

    const qtype = raw.qtype ? String(raw.qtype).trim() : "single";
    const rawAns = raw.answer ? String(raw.answer).trim().toUpperCase() : "A";
    const answer = qtype === "multi" ? rawAns.replace(/[^A-F]/g, "") || "A" : rawAns.slice(0, 1) || "A";

    const normalized = {
      id,
      module: moduleName,
      subType,
      source,
      year,
      materialId,
      materialType,
      materialText,
      materialImages,
      stem: raw.stem ? String(raw.stem) : "",
      stemImages,
      options,
      answer,
      analysis: raw.analysis ? String(raw.analysis) : "暂无解析。"
    };

    // 保留 kaogong.db 扩展字段（省份、题型、考点、深度解析、争议核查等）
    if (raw.qid) normalized.qid = String(raw.qid);
    if (raw.region) normalized.region = String(raw.region).trim();
    if (raw.qtype) normalized.qtype = qtype;
    if (raw.dbSource) normalized.dbSource = String(raw.dbSource).trim();
    if (raw.materialTitle) normalized.materialTitle = String(raw.materialTitle).trim();
    if (raw.kadian) normalized.kadian = String(raw.kadian).trim();
    if (raw.freq) normalized.freq = Number(raw.freq);
    if (raw.nPaper) normalized.nPaper = Number(raw.nPaper);
    if (raw.deepAnalysis && typeof raw.deepAnalysis === "object") {
      normalized.deepAnalysis = raw.deepAnalysis;
    }
    if (raw.reviewVerified && typeof raw.reviewVerified === "object") {
      normalized.reviewVerified = raw.reviewVerified;
    }
    return normalized;
  }

  window.DEFAULT_QUESTIONS = [
    {
      id: "q_yy_01",
      module: "言语理解",
      subType: "中心理解",
      source: "2026国考模拟",
      year: 2026,
      materialId: "",
      materialText: "",
      materialImages: [],
      stem: "在信息高度碎片化的时代，短视频以极低的接收门槛迅速占领了人们的闲暇时间。然而，过度沉溺于被动投喂的感官刺激，不仅会削弱深度阅读所需的专注力，更可能让人在算法编织的“信息茧房”中丧失独立思考的能力。因此，保持一定的纸质阅读与慢思考习惯，显得尤为可贵。\n\n这段文字意在强调：",
      stemImages: [],
      options: [
        { key: "A", text: "短视频平台的算法推荐机制亟待规范" },
        { key: "B", text: "信息碎片化是导致专注力下降的根本原因" },
        { key: "C", text: "在碎片化时代应坚守深度阅读与独立思考" },
        { key: "D", text: "纸质阅读比短视频更能提供丰富的知识" }
      ],
      answer: "C",
      analysis: "文段先指出短视频带来的“削弱专注力、丧失独立思考”等问题，最后用“因此”引出主旨句：保持一定的纸质阅读与慢思考习惯尤为可贵。C项为同义转述，当选。"
    },
    {
      id: "q_yy_02",
      module: "言语理解",
      subType: "逻辑填空",
      source: "2025年省考真题",
      year: 2025,
      materialId: "",
      materialText: "",
      materialImages: [],
      stem: "传统村落承载着中华农耕文明的深厚记忆，其保护不能停留在“标本式”的静态封存，而应通过引入适度文旅、盘活闲置宅基地等方式，让古老村落在现代生活中重新焕发生机，实现______式的可持续发展。\n\n填入画横线部分最恰当的一项是：",
      stemImages: [],
      options: [
        { key: "A", text: "活态化" },
        { key: "B", text: "封闭化" },
        { key: "C", text: "标准化" },
        { key: "D", text: "商业化" }
      ],
      answer: "A",
      analysis: "横线前通过“不能停留在‘标本式’的静态封存，而应……重新焕发生机”形成反义对应，“静态封存”的反面即为“活态化”。"
    },
    {
      id: "q_pd_01",
      module: "判断推理",
      subType: "定义判断",
      source: "2024年多省联考",
      year: 2024,
      materialId: "",
      materialText: "",
      materialImages: [],
      stem: "“沉没成本谬误”是指人们在决定是否去做一件事情时，不仅是看这件事对自己有没有好处，而且也看过去是不是已经在这件事情上有过投入，从而为了挽回已经付出且不可收回的成本，继续做出不理性的追加投入。\n\n根据上述定义，下列属于沉没成本谬误的是：",
      stemImages: [],
      options: [
        { key: "A", text: "小王花300元买了演唱会门票，演出当天发高烧，但仍觉得“钱都花了不去太亏”，硬撑着看完" },
        { key: "B", text: "小李发现某只股票基本面恶化后，果断割肉卖出，避免进一步亏损" },
        { key: "C", text: "某企业研发新产品投入500万元后，经评估市场前景广阔，决定再追加200万元" },
        { key: "D", text: "小张在超市看到某品牌牛奶打折，虽然家里还有库存，但还是多买了一箱" }
      ],
      answer: "A",
      analysis: "关键词：①已经付出且不可收回的成本；②为了挽回过去投入而做出不理性的决定。A项门票钱已不可收回，发高烧仍硬撑着看属于典型的沉没成本谬误。"
    },
    {
      id: "q_pd_02",
      module: "判断推理",
      subType: "逻辑判断",
      source: "2022年国考真题",
      year: 2022,
      materialId: "",
      materialText: "",
      materialImages: [],
      stem: "某研究团队对3000名成年人进行了为期5年的追踪调查，发现每天步行超过8000步的人群，其心血管疾病发病率比每天步行不足4000步的人群低35%。研究人员据此得出结论：增加日常步行量能够显著降低心血管疾病的发病风险。\n\n以下哪项如果为真，最能削弱上述结论？",
      stemImages: [],
      options: [
        { key: "A", text: "步行速度越快，对心肺功能的锻炼效果越明显" },
        { key: "B", text: "部分参与调查者在追踪期间改变了饮食习惯" },
        { key: "C", text: "每天步行不足4000步的人群中，绝大多数原本就患有基础心血管疾病导致行动不便" },
        { key: "D", text: "除了步行之外，游泳和骑行同样有助于预防心血管疾病" }
      ],
      answer: "C",
      analysis: "C项指出“因果倒置”：不是因为步行少导致心血管病，而是因为原本就有基础疾病导致步行少，最强削弱。"
    },
    {
      id: "q_pd_03",
      module: "判断推理",
      subType: "图形推理",
      source: "2023年省考真题",
      year: 2023,
      materialId: "",
      materialText: "",
      materialImages: [],
      stem: "从所给的四个图形特征中，观察下图前4个图形的共同规律，问号处应填入具有什么特征的图形？（可直接在图上用 Apple Pencil 标出封闭面数或对称轴）",
      stemImages: [GRAPH_REASONING_SVG],
      options: [
        { key: "A", text: "仅含1个封闭面且为非对称图形" },
        { key: "B", text: "属于轴对称图形且内部直线将其等分为对称区域" },
        { key: "C", text: "全部由曲线构成且无交点" },
        { key: "D", text: "由3个独立不相交的部分组成" }
      ],
      answer: "B",
      analysis: "观察前4个图形，均为轴对称图形，且内部线条均经过对称中心将图形划分为对称区域，故B项符合规律。"
    },
    {
      id: "q_sl_01",
      module: "数量关系",
      subType: "行程问题",
      source: "2019年事业编真题",
      year: 2019,
      materialId: "",
      materialText: "",
      materialImages: [],
      stem: "甲、乙两车同时从A、B两地相向而行，甲车速度为60千米/小时，乙车速度为40千米/小时。两车在距离中点30千米处相遇，则A、B两地相距多少千米？（可点击右上角展开「演草板」画线段图）",
      stemImages: [],
      options: [
        { key: "A", text: "240" },
        { key: "B", text: "300" },
        { key: "C", text: "360" },
        { key: "D", text: "400" }
      ],
      answer: "B",
      analysis: "相遇时甲车比乙车多走了 30 × 2 = 60 千米。甲车每小时比乙车多走 60 - 40 = 20 千米，故相遇时间为 60 ÷ 20 = 3 小时。两地距离 = (60 + 40) × 3 = 300 千米。"
    },
    {
      id: "q_zz_01",
      module: "政治理论",
      subType: "时政与理论",
      source: "2026国考模拟",
      year: 2026,
      materialId: "",
      materialText: "",
      materialImages: [],
      stem: "高质量发展是全面建设社会主义现代化国家的首要任务。下列关于发展“新质生产力”的表述，最准确的一项是：",
      stemImages: [],
      options: [
        { key: "A", text: "以传统要素大规模投入为核心驱动力" },
        { key: "B", text: "以科技创新为主导，具有高科技、高效能、高质量特征" },
        { key: "C", text: "只适用于互联网和人工智能等新兴行业，与传统产业无关" },
        { key: "D", text: "以牺牲生态环境为代价换取短期GDP高速增长" }
      ],
      answer: "B",
      analysis: "新质生产力是由技术革命性突破、生产要素创新性配置、产业深度转型升级而催生的当代先进生产力，特点是创新，关键在质优，本质是先进生产力。B项表述最准确。"
    },
    {
      id: "q_zl_01",
      module: "资料分析",
      subType: "现期比重",
      source: "2024年国考模拟",
      year: 2024,
      materialId: "mat_2024_digital",
      materialText: SHARED_MAT_TEXT,
      materialImages: [DATA_CHART_SVG],
      stem: "【资料第1题】2024年，该省数字产品制造业营业收入占数字经济核心产业总营业收入的比重约为：",
      stemImages: [],
      options: [
        { key: "A", text: "33.9%" },
        { key: "B", text: "41.7%" },
        { key: "C", text: "45.2%" },
        { key: "D", text: "51.4%" }
      ],
      answer: "B",
      analysis: "比重 = 7680 ÷ 18420 ≈ 41.69%，最接近 B 项 41.7%。"
    },
    {
      id: "q_zl_02",
      module: "资料分析",
      subType: "间隔/基期增速",
      source: "2024年国考模拟",
      year: 2024,
      materialId: "mat_2024_digital",
      materialText: SHARED_MAT_TEXT,
      materialImages: [DATA_CHART_SVG],
      stem: "【资料第2题】2023年，该省数字经济核心产业营业收入的同比增速为：",
      stemImages: [],
      options: [
        { key: "A", text: "10.7%" },
        { key: "B", text: "11.5%" },
        { key: "C", text: "12.5%" },
        { key: "D", text: "14.3%" }
      ],
      answer: "A",
      analysis: "材料给出2024年增速为12.5%，较上年同期提高1.8个百分点，故2023年增速 = 12.5% - 1.8% = 10.7%。"
    },
    {
      id: "q_zl_03",
      module: "资料分析",
      subType: "增速比较",
      source: "2024年国考模拟",
      year: 2024,
      materialId: "mat_2024_digital",
      materialText: SHARED_MAT_TEXT,
      materialImages: [DATA_CHART_SVG],
      stem: "【资料第3题】2024年，该省数字经济核心产业中，同比增速最快的门类是：",
      stemImages: [],
      options: [
        { key: "A", text: "数字产品制造业" },
        { key: "B", text: "数字技术应用业" },
        { key: "C", text: "数字要素驱动业" },
        { key: "D", text: "数字产品服务业" }
      ],
      answer: "B",
      analysis: "四类增速分别为：制造10.2%、技术应用15.6%、要素驱动14.0%、产品服务8.4%，最高为数字技术应用业（15.6%）。"
    }
  ];

  // 内置按考试比例组卷预设：3 套全真模考卷 + 6 套单模块标准套卷（支持两级细分题型配额与限时模考时长联动）
  window.DEFAULT_PROPORTION_PRESETS = [
    {
      id: "preset_zhice_100",
      name: "职测全真卷（100题/90分）",
      category: "full",
      examMinutes: 90,
      quotas: {
        政治理论: 10,
        常识判断: 10,
        言语理解与表达: 25,
        数量关系: 10,
        判断推理: 30,
        资料分析: 15
      },
      subQuotas: {
        言语理解与表达: { 逻辑填空: 10, 片段阅读: 10, 语句表达: 5 },
        判断推理: { 图形推理: 5, 定义判断: 10, 类比推理: 5, 逻辑判断: 10 }
      }
    },
    {
      id: "preset_shengkao_120",
      name: "省考全真卷（120题/120分）",
      category: "full",
      examMinutes: 120,
      quotas: {
        政治理论: 10,
        常识判断: 10,
        言语理解与表达: 30,
        数量关系: 15,
        判断推理: 35,
        资料分析: 20
      },
      subQuotas: {
        言语理解与表达: { 逻辑填空: 10, 片段阅读: 14, 语句表达: 6 },
        判断推理: { 图形推理: 10, 定义判断: 10, 类比推理: 5, 逻辑判断: 10 }
      }
    },
    {
      id: "preset_guokao_135",
      name: "国考全真卷（135题/120分）",
      category: "full",
      examMinutes: 120,
      quotas: {
        政治理论: 20,
        常识判断: 15,
        言语理解与表达: 30,
        数量关系: 15,
        判断推理: 35,
        资料分析: 20
      },
      subQuotas: {
        言语理解与表达: { 逻辑填空: 10, 片段阅读: 14, 语句表达: 6 },
        判断推理: { 图形推理: 10, 定义判断: 10, 类比推理: 5, 逻辑判断: 10 }
      }
    },
    {
      id: "preset_mod_zz",
      name: "政治理论标准卷（20题）",
      category: "single",
      examMinutes: 15,
      quotas: { 政治理论: 20 },
      subQuotas: {}
    },
    {
      id: "preset_mod_cs",
      name: "常识判断标准卷（20题）",
      category: "single",
      examMinutes: 15,
      quotas: { 常识判断: 20 },
      subQuotas: {}
    },
    {
      id: "preset_mod_yy",
      name: "言语标准套卷（30题）",
      category: "single",
      examMinutes: 30,
      quotas: { 言语理解与表达: 30 },
      subQuotas: { 言语理解与表达: { 逻辑填空: 10, 片段阅读: 14, 语句表达: 6 } }
    },
    {
      id: "preset_mod_sl",
      name: "数量关系标准卷（15题）",
      category: "single",
      examMinutes: 15,
      quotas: { 数量关系: 15 },
      subQuotas: {}
    },
    {
      id: "preset_mod_pd",
      name: "判断推理标准套卷（35题）",
      category: "single",
      examMinutes: 35,
      quotas: { 判断推理: 35 },
      subQuotas: { 判断推理: { 图形推理: 10, 定义判断: 10, 类比推理: 5, 逻辑判断: 10 } }
    },
    {
      id: "preset_mod_zl",
      name: "资料分析标准卷（20题）",
      category: "single",
      examMinutes: 25,
      quotas: { 资料分析: 20 },
      subQuotas: {}
    }
  ];

  // 细分题型关键词归类映射（兼容不同题库命名差异）
  window.SUBTYPE_KEYWORD_GROUPS = {
    逻辑填空: ["逻辑填空", "选词填空", "实词", "成语", "虚词"],
    片段阅读: ["片段阅读", "中心理解", "主旨", "意图", "细节", "标题", "词句理解", "态度"],
    语句表达: ["语句表达", "语句排序", "语句填空", "接语选择", "下文推断"],
    图形推理: ["图形推理", "图推"],
    定义判断: ["定义判断", "定义"],
    类比推理: ["类比推理", "类比"],
    逻辑判断: ["逻辑判断", "削弱", "加强", "翻译推理", "真假推理", "组合排列", "日常结论"]
  };

  // 标准 JSON 导入模板（含 year 字段说明）
  window.JSON_IMPORT_TEMPLATE = JSON.stringify(
    [
      {
        id: "demo_yy_2025_01",
        module: "言语理解",
        subType: "中心理解",
        source: "2025年国考真题",
        year: 2025,
        materialId: "",
        materialText: "",
        materialImages: [],
        stem: "这是一道标准单选题示例（支持在题干上用 Apple Pencil 勾画）。",
        stemImages: [],
        options: [
          { key: "A", text: "选项A内容" },
          { key: "B", text: "选项B内容" },
          { key: "C", text: "选项C内容" },
          { key: "D", text: "选项D内容" }
        ],
        answer: "A",
        analysis: "这里填写详细解析。"
      },
      {
        id: "demo_zl_2025_01",
        module: "资料分析",
        subType: "平均数计算",
        source: "2025年省考真题",
        year: 2025,
        materialId: "mat_demo_2025",
        materialText: "2024年某市接待国内游客5200万人次，实现旅游总收入680亿元。",
        materialImages: [],
        stem: "【一材多题示例】2024年该市人均旅游消费约为多少元？",
        stemImages: [],
        options: [
          { key: "A", text: "1100元" },
          { key: "B", text: "1308元" },
          { key: "C", text: "1520元" },
          { key: "D", text: "1680元" }
        ],
        answer: "B",
        analysis: "680亿元 ÷ 5200万人次 ≈ 1307.7元，选B。"
      }
    ],
    null,
    2
  );

  window.QuestionUtils = {
    extractYear,
    classifyMaterialType,
    assignMaterialTypesForBank,
    normalizeQuestion
  };
})();
