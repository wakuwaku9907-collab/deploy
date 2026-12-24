// 极简安全 Service Worker：仅缓存核心外壳文件（Network-First），严禁缓存海量题库 JSON 分片与图片目录
const SHELL_CACHE = "gongkao-shuati-shell-v1";
const SHELL_FILES = [
  "./",
  "./index.html",
  "./style.css",
  "./db.js",
  "./data.js",
  "./canvas.js",
  "./app.js",
  "./manifest.json",
  "./icon.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isHeavyOrExcluded(url) {
  const path = url.pathname.toLowerCase();
  // 严禁拦截或缓存题库分片、大 JSON 及任何图片目录/图片文件
  if (path.includes("/images/") || path.includes("/banks/")) return true;
  if (/bank_\d+\.json$/.test(path) || path.endsWith("my_bank.json") || path.endsWith("bank_manifest.json")) return true;
  if (/\.(png|jpg|jpeg|gif|webp|bmp|ico)$/.test(path)) return true;
  return false;
}

function isShellAsset(url) {
  const path = url.pathname.toLowerCase();
  return (
    path.endsWith("/") ||
    path.endsWith("/index.html") ||
    path.endsWith("/style.css") ||
    path.endsWith("/db.js") ||
    path.endsWith("/data.js") ||
    path.endsWith("/canvas.js") ||
    path.endsWith("/app.js") ||
    path.endsWith("/manifest.json") ||
    path.endsWith("/icon.svg")
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isHeavyOrExcluded(url) || !isShellAsset(url)) return;

  // Network-First：优先拉取最新版，离线时回退到外壳缓存
  event.respondWith(
    fetch(req)
      .then((resp) => {
        if (resp && resp.status === 200) {
          const copy = resp.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return resp;
      })
      .catch(() => caches.match(req))
  );
});
