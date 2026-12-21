// 高清 Apple Pencil 手写画布引擎：支持 devicePixelRatio、相对归一化坐标(0~1)、仅笔绘制防误触（兼容 iPad Safari stylus 与 Windows 鼠标）
(function () {
  const TOOL_BASE = {
    "pen-red": { color: "#dc2626", isPen: true, alpha: 1, mode: "source-over" },
    "pen-black": { color: "#0f172a", isPen: true, alpha: 1, mode: "source-over" },
    "pen-blue": { color: "#2563eb", isPen: true, alpha: 1, mode: "source-over" },
    "hl-yellow": { color: "#facc15", width: 18, alpha: 0.36, mode: "multiply" },
    "hl-green": { color: "#4ade80", width: 18, alpha: 0.34, mode: "multiply" },
    "hl-pink": { color: "#f472b6", width: 18, alpha: 0.34, mode: "multiply" },
    eraser: { color: "#000000", width: 22, alpha: 1, mode: "destination-out" }
  };

  class InkCanvas {
    constructor(canvasEl, options = {}) {
      this.canvas = canvasEl;
      this.ctx = canvasEl.getContext("2d");
      this.onChange = options.onChange || null;
      this.getTool = options.getTool || (() => "pen-red");
      this.getPenWidth = options.getPenWidth || (() => 2.2);
      this.getPencilOnly = options.getPencilOnly || (() => true);
      this.isScratchpad = !!options.isScratchpad;

      this.strokes = [];
      this.currentStroke = null;
      this.activePointerId = null;
      this.width = 1;
      this.height = 1;

      this._bindEvents();
      this.resize();
      if (typeof ResizeObserver !== "undefined" && this.canvas.parentElement) {
        this._ro = new ResizeObserver(() => this.resize());
        this._ro.observe(this.canvas.parentElement);
      }
    }

    _bindEvents() {
      this.canvas.addEventListener("pointerdown", (e) => this._onPointerDown(e), { passive: false });
      this.canvas.addEventListener("pointermove", (e) => this._onPointerMove(e), { passive: false });
      this.canvas.addEventListener("pointerup", (e) => this._onPointerUp(e));
      this.canvas.addEventListener("pointercancel", (e) => this._onPointerUp(e));

      // iPad Safari 兜底：仅在确认是 Apple Pencil (touchType === 'stylus') 时阻止默认滚动，手指 touch 绝不锁死页面滚动
      this.canvas.addEventListener(
        "touchstart",
        (e) => {
          if (this.getPencilOnly()) {
            const touch = e.touches && e.touches[0];
            if (touch && touch.touchType === "stylus") {
              e.preventDefault();
            }
          } else if (this.isScratchpad || this.getTool() !== "select") {
            e.preventDefault();
          }
        },
        { passive: false }
      );

      this.canvas.addEventListener(
        "touchmove",
        (e) => {
          if (this.getPencilOnly()) {
            const touch = e.touches && e.touches[0];
            if (touch && touch.touchType === "stylus") {
              e.preventDefault();
            }
          } else if (this.isScratchpad || this.getTool() !== "select") {
            e.preventDefault();
          }
        },
        { passive: false }
      );
    }

    updateInteractionMode() {
      const tool = this.getTool();
      const pencilOnly = this.getPencilOnly();
      const surface = this.canvas.parentElement;

      if (this.isScratchpad) {
        this.canvas.style.pointerEvents = "auto";
        this.canvas.style.touchAction = pencilOnly ? "pan-y" : "none";
        return;
      }

      if (tool === "select") {
        this.canvas.classList.remove("interactive", "pencil-only");
        if (surface) surface.classList.remove("drawing-active");
      } else if (pencilOnly) {
        this.canvas.classList.remove("interactive");
        this.canvas.classList.add("pencil-only");
        if (surface) surface.classList.remove("drawing-active");
      } else {
        this.canvas.classList.remove("pencil-only");
        this.canvas.classList.add("interactive");
        if (surface) surface.classList.add("drawing-active");
      }
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      this.width = rect.width;
      this.height = rect.height;
      this.canvas.width = Math.round(rect.width * dpr);
      this.canvas.height = Math.round(rect.height * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.redraw();
    }

    _shouldAcceptPointer(e) {
      const tool = this.getTool();
      if (!this.isScratchpad && tool === "select") return false;
      if (e.pointerType === "mouse" && e.button !== 0) return false;
      // 仅笔绘制防误触：开启后忽略手指 touch，仅响应 Apple Pencil (pen) 或电脑端鼠标 (mouse)
      if (this.getPencilOnly() && e.pointerType === "touch") return false;
      return true;
    }

    _getNormPoint(e) {
      const rect = this.canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
      const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / (rect.height || 1)));
      return [Number(x.toFixed(4)), Number(y.toFixed(4))];
    }

    _onPointerDown(e) {
      if (!this._shouldAcceptPointer(e)) return;
      e.preventDefault();
      this.activePointerId = e.pointerId;
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      const rawTool = this.getTool();
      const toolKey = this.isScratchpad
        ? rawTool === "eraser"
          ? "eraser"
          : rawTool === "select"
          ? "pen-black"
          : rawTool
        : rawTool;

      const base = TOOL_BASE[toolKey] || TOOL_BASE["pen-red"];
      const width = base.isPen ? Number(this.getPenWidth()) || 2.2 : base.width;

      const pt = this._getNormPoint(e);
      this.currentStroke = {
        tool: toolKey,
        width,
        points: [pt]
      };
      this.strokes.push(this.currentStroke);
      this.redraw();
    }

    _onPointerMove(e) {
      if (this.activePointerId !== e.pointerId || !this.currentStroke) return;
      e.preventDefault();
      const pt = this._getNormPoint(e);
      const pts = this.currentStroke.points;
      const last = pts[pts.length - 1];
      const dx = (pt[0] - last[0]) * this.width;
      const dy = (pt[1] - last[1]) * this.height;
      if (dx * dx + dy * dy < 2.2) return;
      pts.push(pt);
      this.redraw();
    }

    _onPointerUp(e) {
      if (this.activePointerId !== e.pointerId) return;
      this.activePointerId = null;
      this.currentStroke = null;
      if (this.onChange) this.onChange(this.getStrokes());
    }

    redraw() {
      const ctx = this.ctx;
      ctx.clearRect(0, 0, this.width, this.height);

      for (const stroke of this.strokes) {
        const base = TOOL_BASE[stroke.tool] || TOOL_BASE["pen-red"];
        const pts = stroke.points;
        if (!pts || pts.length === 0) continue;
        const w = stroke.width || base.width || 2.2;

        ctx.save();
        ctx.globalCompositeOperation = base.mode || "source-over";
        ctx.globalAlpha = base.alpha;
        ctx.strokeStyle = base.color;
        ctx.fillStyle = base.color;
        ctx.lineWidth = w;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        if (pts.length === 1) {
          ctx.beginPath();
          ctx.arc(pts[0][0] * this.width, pts[0][1] * this.height, w / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(pts[0][0] * this.width, pts[0][1] * this.height);
          for (let i = 1; i < pts.length; i++) {
            ctx.lineTo(pts[i][0] * this.width, pts[i][1] * this.height);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    setStrokes(strokes) {
      this.strokes = Array.isArray(strokes) ? JSON.parse(JSON.stringify(strokes)) : [];
      this.redraw();
    }

    getStrokes() {
      return JSON.parse(JSON.stringify(this.strokes));
    }

    undo() {
      if (this.strokes.length === 0) return false;
      this.strokes.pop();
      this.redraw();
      if (this.onChange) this.onChange(this.getStrokes());
      return true;
    }

    clear() {
      if (this.strokes.length === 0) return false;
      this.strokes = [];
      this.redraw();
      if (this.onChange) this.onChange(this.getStrokes());
      return true;
    }
  }

  window.InkCanvas = InkCanvas;
})();
