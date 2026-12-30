const PLUGIN_ID = "asmr-one";
const API_HOSTS = ["api.asmr.one", "api.asmr-200.com", "api.asmr-100.com", "api.asmr-300.com"];
const ALLOWED_HOSTS = API_HOSTS.concat(["raw.kiko-play-niptan.one", "fast.kiko-play-niptan.one", "large.kiko-play-niptan.one"]);
const PAGE_SIZE = 20;
const CACHE_MS = 3 * 60 * 1000;
const SORTS = [
  { id: "create_date", label: "收录时间" },
  { id: "release", label: "发售时间" },
  { id: "dl_count", label: "下载量" },
  { id: "rate_average_2dp", label: "评分" },
];
const PROGRESS = {
  marked: "已标记",
  listening: "正在听",
  listened: "已听完",
  replay: "想重听",
  postponed: "搁置",
};
const GROUPS = [
  {
    id: "public",
    label: "公开作品",
    search: "public",
    filters: [
      { id: "latest", label: "全部作品" },
      { id: "subtitled", label: "带字幕" },
      { id: "popular", label: "热门作品" },
    ],
  },
  {
    id: "account",
    label: "我的账号",
    search: "account",
    filters: [
      { id: "marked", label: "我的标记" },
      { id: "listening", label: "正在听" },
      { id: "listened", label: "已听完" },
      { id: "replay", label: "想重听" },
      { id: "postponed", label: "搁置" },
      { id: "all-reviews", label: "全部记录" },
      { id: "recommend", label: "为我推荐" },
    ],
  },
  {
    id: "playlists",
    label: "我的播放列表",
    search: "playlists",
    filters: [
      { id: "pl-all", label: "全部" },
      { id: "pl-owned", label: "我创建的" },
      { id: "pl-liked", label: "我收藏的" },
    ],
  },
];

let config = { username: "", password: "", token: "" };
let session = null;
let authError = "";
let authPromise = null;
let generation = 0;
let preferredHost = API_HOSTS[0];
let requestSeq = 0;
let saveChain = Promise.resolve();
const workCache = new Map();
const trackCache = new Map();
const playlistCache = new Map();

let state = {
  groupId: "public", filterId: "latest", query: "", page: 1,
  sortId: "create_date", order: "desc",
  items: [], total: 0, pageSize: PAGE_SIZE, hasMore: false, status: "loading", error: "",
};

const list = (v) => Array.isArray(v) ? v : [];
function clip(v, max) {
  return Array.from(String(v == null ? "" : v).replace(/\s+/g, " ").trim()).slice(0, max).join("");
}
// Harbor measures some text limits in UTF-16 code units.
function cut(v, max) {
  let out = clip(v, max);
  while (out.length > max) out = Array.from(out).slice(0, -1).join("");
  return out;
}
function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  }
  const s = p.toString();
  return s ? "?" + s : "";
}
function error(message, extra) {
  return Object.assign(new Error(message), extra || {});
}
async function notify(message, level) {
  try {
    await harbor.call("notify", { message: cut(message, 80), level: level || "success" });
  } catch (_) {}
}
function safeUrl(raw) {
  if (typeof raw !== "string" || !raw) return "";
  try {
    const u = new URL(raw, "https://" + preferredHost);
    const host = u.hostname.toLowerCase();
    if (u.protocol !== "https:" || u.username || u.password) return "";
    if (!ALLOWED_HOSTS.some((h) => host === h || host.endsWith("." + h))) return "";
    return u.href;
  } catch (_) {
    return "";
  }
}

async function rawRequest(path, options) {
  const o = options || {};
  const method = o.method || "httpGet";
  const hosts = [preferredHost].concat(API_HOSTS.filter((h) => h !== preferredHost));
  const attempts = method === "httpGet" ? 2 : 1;
  let lastError = error("连接不上 asmr.one，请稍后重试", { network: true });
  for (let i = 0; i < attempts; i++) {
    const host = hosts[i];
    const headers = { Accept: "application/json, text/plain, */*" };
    if (o.token) headers.Authorization = "Bearer " + o.token;
    const args = { url: "https://" + host + path, headers, includeHeaders: true, timeoutMs: method === "httpGet" ? 6500 : 10000 };
    if (o.body !== undefined) {
      headers["Content-Type"] = "application/json";
      args.body = JSON.stringify(o.body);
    }
    let response;
    try {
      response = await harbor.call(method, args);
    } catch (e) {
      if (e && e.message === "响应过大") throw error("asmr.one 返回的内容过大");
      lastError = error("连接不上 asmr.one，请稍后重试", { network: true });
      continue;
    }
    const status = Number(response && response.status);
    if (status >= 500 && i + 1 < attempts) {
      lastError = error("asmr.one 暂时不可用（" + status + "）", { status, network: true });
      continue;
    }
    let data = null;
    try {
      const body = response && response.body;
      data = typeof body === "string" ? (body ? JSON.parse(body) : null) : body;
    } catch (_) {
      if (status >= 200 && status < 300) throw error("asmr.one 返回的数据无法读取");
    }
    if (status < 200 || status >= 300) {
      const message = status === 401 ? "登录已失效，请重新登录"
        : status === 404 ? "没有找到这个作品或内容"
        : status === 403 ? "asmr.one 拒绝访问这个内容"
        : status === 429 ? "请求太频繁，请稍后重试"
        : "asmr.one 请求失败（" + status + "）";
      throw error(message, { status });
    }
    if (method === "httpGet") preferredHost = host;
    return data;
  }
  throw lastError;
}

function configured() {
  return Boolean(config.username || config.password || config.token);
}
function save() {
  const value = { ...config };
  saveChain = saveChain.catch(() => {}).then(() => harbor.call("storageSet", { value }));
  return saveChain;
}
function validUser(user) {
  return Boolean(user && user.loggedIn !== false && user.name && user.name !== "guest");
}

async function login(force) {
  await ready;
  if (!configured()) throw error("请在插件设置中填写 asmr.one 的用户名和密码", { needLogin: true });
  if (authPromise) return authPromise;
  if (!force && session) return session;
  if (!force && authError) throw error(authError, { needLogin: true });

  const gen = generation;
  const snapshot = { ...config };
  const promise = (async () => {
    try {
      let token = "";
      let user = null;
      if (snapshot.token) {
        try {
          const me = await rawRequest("/api/auth/me", { token: snapshot.token });
          if (me && validUser(me.user)) {
            token = snapshot.token;
            user = me.user;
          }
        } catch (e) {
          if (e.status !== 401 && e.status !== 403) throw e;
        }
      }
      if (!token) {
        if (!snapshot.username || !snapshot.password) throw error("请填写完整的用户名和密码", { incomplete: true });
        const data = await rawRequest("/api/auth/me", {
          method: "httpPost",
          body: { name: snapshot.username, password: snapshot.password },
        });
        if (!data || typeof data.token !== "string" || !data.token) throw error("登录响应无效");
        token = data.token;
        user = data.user;
        if (!validUser(user)) {
          const me = await rawRequest("/api/auth/me", { token });
          user = me && me.user;
        }
        if (!validUser(user)) throw error("登录响应无效");
      }
      if (gen !== generation) throw error("登录设置已更改，请重试", { stale: true });
      session = { token, name: String(user.name), recommenderUuid: user.recommenderUuid || "" };
      config.token = token;
      authError = "";
      try { await save(); } catch (_) {}
      publishSettings();
      return session;
    } catch (e) {
      if (gen !== generation || e.stale) throw error("登录设置已更改，请重试", { stale: true });
      session = null;
      let message;
      if (e.incomplete) message = "登录失败：请填写完整的用户名和密码";
      else if (e.network) message = "登录失败：暂时连接不上 asmr.one";
      else if (e.status === 429) message = "登录失败：请求太频繁，请稍后重试";
      else message = "登录失败：用户名或密码错误，请检查设置";
      authError = message + "，目前使用游客模式";
      config.token = "";
      try { await save(); } catch (_) {}
      publishSettings();
      await notify(authError, "error");
      throw error(authError, { needLogin: true });
    }
  })();
  authPromise = promise;
  try {
    return await promise;
  } finally {
    if (authPromise === promise) authPromise = null;
  }
}

async function accountRequest(path, options) {
  const gen = generation;
  let current = await login(false);
  if (gen !== generation) throw error("登录设置已更改，请重试");
  try {
    const data = await rawRequest(path, { ...(options || {}), token: current.token });
    if (gen !== generation) throw error("登录设置已更改，请重试");
    return data;
  } catch (e) {
    if (e.status !== 401 || gen !== generation) throw e;
    // A 401 means the server did not apply the request, so one renewal is safe.
    if (!session || session.token === current.token) {
      session = null;
      config.token = "";
    }
    current = await login(false);
    if (gen !== generation) throw error("登录设置已更改，请重试");
    try {
      const data = await rawRequest(path, { ...(options || {}), token: current.token });
      if (gen !== generation) throw error("登录设置已更改，请重试");
      return data;
    } catch (again) {
      if (again.status === 401 && gen === generation) {
        session = null;
        authError = "登录已失效，请重新保存设置或再次登录，目前使用游客模式";
        config.token = "";
        await save().catch(() => {});
        publishSettings();
        await notify(authError, "error");
        throw error(authError, { needLogin: true });
      }
      throw again;
    }
  }
}

async function publicGet(path) {
  return rawRequest(path);
}

function cached(map, key, loader, force) {
  const old = map.get(key);
  if (!force && old && Date.now() - old.time < CACHE_MS) return old.promise;
  const promise = Promise.resolve().then(loader);
  map.delete(key);
  map.set(key, { time: Date.now(), promise });
  while (map.size > 60) map.delete(map.keys().next().value);
  promise.catch(() => {
    const current = map.get(key);
    if (current && current.promise === promise) map.delete(key);
  });
  return promise;
}
function getWork(id) {
  return cached(workCache, String(id), async () => {
    const w = await publicGet("/api/workInfo/" + encodeURIComponent(id));
    if (!w || !w.id) throw error("没有找到这个作品");
    return w;
  });
}

const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|oga|opus|wma|webm|mp4|alac|aif|aiff)$/i;
const SUB_EXT = /\.(vtt|lrc|srt)$/i;
function ext(name) {
  const m = String(name || "").match(/\.([^.]+)$/);
  return m ? m[1].toLowerCase() : "";
}
function baseName(name) {
  return String(name || "").replace(/\.[^.]+$/, "");
}
function stableHash(value) {
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 16777619) >>> 0;
    b = Math.imul(b, 33) ^ value.charCodeAt(i);
  }
  return a.toString(36) + (b >>> 0).toString(36);
}
function isAudio(n) {
  if (!n || n.type !== "audio") return false;
  const e = ext(n.title);
  return !["pdf", "txt", "vtt", "lrc", "srt", "ass", "jpg", "jpeg", "png", "webp", "gif", "zip", "rar", "7z"].includes(e);
}

function parseTree(id, tree) {
  const tracks = [];
  const subtitles = [];
  const seen = new Set();
  const folders = new Map();
  function walk(nodes, path, depth) {
    if (depth > 40) return;
    for (const n of list(nodes)) {
      if (!n || typeof n !== "object") continue;
      const title = String(n.title || "");
      if (n.type === "folder" || Array.isArray(n.children)) {
        walk(n.children, path.concat(title), depth + 1);
        continue;
      }
      const full = path.concat(title).join("/");
      if (isAudio(n)) {
        const hash = String(n.hash || "");
        const m = hash.match(/^(\d+)\/(\d+)$/);
        let trackId = m && m[1] === String(id) ? "tr-" + id + "-" + m[2] : "tx-" + id + "-" + stableHash(full);
        if (trackId.length > 80) continue;
        if (seen.has(trackId)) continue;
        seen.add(trackId);
        const folder = JSON.stringify(path);
        if (!folders.has(folder)) folders.set(folder, folders.size + 1);
        tracks.push({
          id: trackId, title, path, folder,
          duration: Number(n.duration),
          url: safeUrl(n.mediaStreamUrl),
          low: safeUrl(n.streamLowQualityUrl),
          download: safeUrl(n.mediaDownloadUrl),
          index: tracks.length + 1,
        });
      } else if (SUB_EXT.test(title)) {
        const urls = [safeUrl(n.mediaStreamUrl), safeUrl(n.mediaDownloadUrl)].filter(Boolean);
        if (urls.length) subtitles.push({ title, path, folder: JSON.stringify(path), urls, size: Number(n.size) || 0 });
      }
    }
  }
  walk(tree, [], 0);
  for (const t of tracks) t.disc = Math.min(folders.get(t.folder) || 1, 99);
  return { tracks: tracks.slice(0, 2000), subtitles };
}
function getTracks(id, force) {
  return cached(trackCache, String(id), async () => {
    const tree = await publicGet("/api/tracks/" + encodeURIComponent(id) + "?v=2");
    if (!Array.isArray(tree)) throw error("asmr.one 没有返回音轨列表");
    return parseTree(id, tree);
  }, force);
}

function circleName(w) {
  return cut((w.circle && w.circle.name) || w.name || "", 120);
}
function cover(w, thumbnail) {
  if (!w) return "";
  const candidates = thumbnail
    ? [w.samCoverUrl, w.thumbnailCoverUrl, w.mainCoverUrl]
    : [w.mainCoverUrl, w.samCoverUrl, w.thumbnailCoverUrl];
  for (const c of candidates) {
    const url = safeUrl(c);
    if (url && url.length <= 2000) return url;
  }
  return w.id ? "https://" + preferredHost + "/api/cover/" + encodeURIComponent(w.id) + ".jpg?type=main" : "";
}
function yearOf(w) {
  const y = Number(String(w.release || "").slice(0, 4));
  return y >= 1888 && y <= 2100 ? y : undefined;
}
function workCard(w) {
  const card = {
    id: "al-" + w.id,
    kind: "album",
    title: cut(w.title, 80) || String(w.source_id || "未命名作品"),
    subtitle: cut(circleName(w), 80),
    poster: cover(w, true),
    open: "plugin",
  };
  const year = yearOf(w);
  if (year) card.year = year;
  if (Number(w.rate_average_2dp) > 0) card.rating = cut(Number(w.rate_average_2dp).toFixed(1), 8);
  if (w.has_subtitle) card.badge = "字幕";
  return card;
}
function cards(works) {
  const seen = new Set();
  const out = [];
  for (const w of list(works)) {
    if (!w || !/^\d+$/.test(String(w.id)) || seen.has(String(w.id))) continue;
    seen.add(String(w.id));
    out.push(workCard(w));
  }
  return out;
}
function toTracks(w, data) {
  return data.tracks.map((t) => {
    const out = {
      id: t.id,
      title: cut(AUDIO_EXT.test(t.title) ? t.title.replace(AUDIO_EXT, "") : t.title, 120) || ("音轨 " + t.index),
      artist: circleName(w),
      album: cut(w.title, 120),
      albumId: "al-" + w.id,
      poster: cover(w, true),
      index: t.index,
      disc: t.disc,
      playable: Boolean(t.url || t.low || t.download),
    };
    if (t.duration > 0 && t.duration <= 86400) out.duration = t.duration;
    return out;
  });
}
function parseId(value) {
  const id = String(value || "");
  let m = id.match(/^al-(\d+)$/);
  if (m) return { kind: "album", id: m[1] };
  m = id.match(/^(?:tr-\d+-[^-]+|tx-\d+-[^-]+)$/);
  if (m) return { kind: "track", id: id.split("-")[1], track: id };
  m = id.match(/^pl-([\w.-]{1,77})$/);
  if (m) return { kind: "playlist", id: m[1] };
  throw error("无法识别这个条目");
}

function searchPath(query, params) {
  const q = String(query || "").trim();
  if (q === "." || q === "..") throw error("请输入有效的搜索词");
  return "/api/search/" + encodeURIComponent(q) + qs(params);
}
function matches(w, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  return [w.title, w.source_id, circleName(w)].concat(list(w.vas).map((v) => v && v.name))
    .some((v) => String(v || "").toLowerCase().includes(q));
}
function playlistName(p) {
  if (p.name === "__SYS_PLAYLIST_LIKED") return "我喜欢的";
  if (p.name === "__SYS_PLAYLIST_MARKED") return "我标记的";
  return cut(p.name, 120) || "未命名播放列表";
}
function pageInfo(data, count, page, fallbackSize) {
  const p = (data && data.pagination) || {};
  const pageSize = Math.max(1, Math.floor(Number(p.pageSize) || fallbackSize || PAGE_SIZE));
  const hasTotal = p.totalCount !== undefined && p.totalCount !== null && Number.isFinite(Number(p.totalCount));
  const total = hasTotal ? Math.max(0, Math.floor(Number(p.totalCount))) : 0;
  return { page, pageSize, total, hasMore: hasTotal ? page * pageSize < total : count >= pageSize };
}

async function fetchPage(s) {
  const page = s.page;
  const query = s.query;
  let data;
  if (s.groupId === "public") {
    const subtitle = s.filterId === "subtitled" ? 1 : 0;
    if (s.filterId === "popular") {
      data = await rawRequest("/api/recommender/popular", {
        method: "httpPost",
        body: { keyword: query, page, pageSize: PAGE_SIZE, subtitle: 0, localSubtitledWorks: [] },
      });
    } else {
      const params = { order: s.sortId, sort: s.order, page, pageSize: PAGE_SIZE, subtitle };
      data = await publicGet(query ? searchPath(query, { ...params, includeTranslationWorks: true }) : "/api/works" + qs(params));
    }
    if (!data || !Array.isArray(data.works)) throw error("asmr.one 没有返回作品列表");
    return { ...pageInfo(data, data.works.length, page), items: cards(data.works) };
  }

  if (s.groupId === "account") {
    if (s.filterId === "recommend") {
      const current = await login(false);
      data = await accountRequest("/api/recommender/recommend-for-user", {
        method: "httpPost",
        body: {
          keyword: query, recommenderUuid: current.recommenderUuid,
          page, pageSize: PAGE_SIZE, subtitle: 0, localSubtitledWorks: [], withPlaylistStatus: [],
        },
      });
    } else {
      data = await accountRequest("/api/review" + qs({
        order: "updated_at", sort: "desc", page,
        filter: s.filterId === "all-reviews" ? "" : s.filterId,
      }));
    }
    if (!data || !Array.isArray(data.works)) throw error("asmr.one 没有返回账号中的作品");
    const works = s.filterId === "recommend" ? data.works : data.works.filter((w) => w && matches(w, query));
    return { ...pageInfo(data, data.works.length, page), items: cards(works) };
  }

  const filterBy = s.filterId === "pl-owned" ? "owned" : s.filterId === "pl-liked" ? "liked" : "all";
  data = await accountRequest("/api/playlist/get-playlists" + qs({ page, pageSize: PAGE_SIZE, filterBy }));
  if (!data || !Array.isArray(data.playlists)) throw error("asmr.one 没有返回播放列表");
  const playlists = data.playlists.filter((p) => p && /^[\w.-]{1,77}$/.test(String(p.id)) &&
    (!query || playlistName(p).toLowerCase().includes(query.toLowerCase())));
  const items = [];
  const seen = new Set();
  for (const p of playlists) {
    const id = "pl-" + p.id;
    if (seen.has(id)) continue;
    seen.add(id);
    playlistCache.set(String(p.id), p);
    const first = list(p.works)[0] || list(p.firstWorks)[0];
    const poster = safeUrl(p.coverUrl || p.cover_url || p.mainCoverUrl || "") || (first ? cover(first, true) : "");
    items.push({
      id, kind: "playlist", title: cut(playlistName(p), 80),
      subtitle: Number(p.works_count) >= 0 && p.works_count != null ? cut(p.works_count + " 部作品", 80) : "",
      poster, open: "plugin",
    });
  }
  return { ...pageInfo(data, data.playlists.length, page), items };
}

function publish() {
  const view = {
    groups: GROUPS,
    activeGroupId: state.groupId,
    activeFilterId: state.filterId,
    items: state.items,
    status: state.status,
    error: cut(state.error, 200),
    searchable: true,
    searchScope: "group",
    query: state.query,
    views: ["poster", "list"],
    page: state.page,
    pageSize: state.pageSize,
    total: state.total,
    hasMore: state.hasMore,
  };
  if (state.groupId === "public" && state.filterId !== "popular") {
    view.sorts = SORTS;
    view.activeSortId = state.sortId;
    view.sortOrder = state.order;
  }
  if (state.status === "error" && state.needLogin) view.action = "settings";
  harbor.setLibrary(view);
}

async function load(next) {
  const seq = ++requestSeq;
  const gen = generation;
  const same = next.groupId === state.groupId && next.filterId === state.filterId;
  state = { ...state, ...next, items: same ? state.items : [], status: "loading", error: "", needLogin: false };
  publish();
  try {
    await ready;
    let result;
    // Retry only transient authentication failures when the user opens the page or retries.
    if (state.groupId !== "public" && configured() && !session && authError && next.retryAuth) {
      authError = "";
    }
    result = await fetchPage(state);
    if (seq !== requestSeq || gen !== generation) return;
    state = { ...state, ...result, status: "ready", error: "" };
  } catch (e) {
    if (seq !== requestSeq || gen !== generation) return;
    state = {
      ...state, items: [], total: 0, hasMore: false, status: "error",
      error: (e && e.message) || "加载失败，请重试",
      needLogin: Boolean(e && e.needLogin),
    };
  }
  publish();
}
function reload() {
  return load({ groupId: state.groupId, filterId: state.filterId, query: state.query, page: state.page });
}

function publishSettings() {
  let notice = "当前为游客模式，可以浏览、搜索和播放公开作品。";
  if (session) notice = "已登录：" + session.name;
  else if (authError) notice = authError;
  else if (configured()) notice = "正在登录…";
  harbor.setSettings({
    description: "登录可选。不填写账号也能浏览、搜索和播放；登录后可查看 asmr.one 账号中的标记、收听进度、推荐和播放列表。要退出登录并返回游客模式，请清空用户名和密码后保存。",
    notice: cut(notice, 200),
    fields: [
      { id: "username", type: "text", label: "用户名（可选）", value: config.username, placeholder: "留空则以游客身份使用" },
      { id: "password", type: "password", label: "密码（可选）", value: config.password },
    ],
  });
}

async function playlistWorks(id) {
  const result = [];
  let page = 1;
  let total = 0;
  const started = Date.now();
  do {
    const data = await accountRequest("/api/playlist/get-playlist-works" + qs({ id, page, pageSize: 100 }));
    if (!data || !Array.isArray(data.works)) throw error("asmr.one 没有返回播放列表中的作品");
    result.push(...data.works);
    const info = pageInfo(data, data.works.length, page, 100);
    total = info.total || result.length;
    if (!info.hasMore || !data.works.length) break;
    page++;
  } while (result.length < 500 && Date.now() - started < 9000);
  return { works: result.slice(0, 500), total: Math.max(total, result.length) };
}

async function playlistDetail(id) {
  const gen = generation;
  const [meta, content] = await Promise.all([
    accountRequest("/api/playlist/get-playlist-metadata" + qs({ id })),
    playlistWorks(id),
  ]);
  const p = (meta && (meta.playlist || meta.playlistMetadata)) || meta || playlistCache.get(id) || {};
  const unique = [];
  const seenWorks = new Set();
  for (const w of content.works) {
    if (!w || !/^\d+$/.test(String(w.id)) || seenWorks.has(String(w.id))) continue;
    seenWorks.add(String(w.id));
    unique.push(w);
  }
  const loaded = new Array(unique.length);
  let cursor = 0;
  let failed = 0;
  const started = Date.now();
  async function worker() {
    while (cursor < unique.length && Date.now() - started < 8000) {
      const i = cursor++;
      try {
        const w = unique[i];
        loaded[i] = toTracks(w, await getTracks(w.id));
      } catch (_) {
        failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, unique.length) }, worker));
  if (gen !== generation) throw error("登录设置已更改，请重试");
  const tracks = [];
  const seen = new Set();
  let included = 0;
  for (let i = 0; i < loaded.length; i++) {
    if (!loaded[i]) continue;
    included++;
    for (const t of loaded[i]) {
      if (seen.has(t.id) || tracks.length >= 2000) continue;
      seen.add(t.id);
      tracks.push({ ...t, index: tracks.length + 1, disc: Math.min(i + 1, 99) });
    }
  }
  if (unique.length && !included) throw error("播放列表中的音频加载失败，请重试");
  let overview = String(p.description || "").trim();
  if (included < content.total || tracks.length >= 2000) {
    overview += (overview ? "\n" : "") + "此播放列表共有 " + content.total + " 部作品，当前加载了 " + included + " 部。可以搜索相应作品，单独打开收听。";
  }
  if (failed) overview += "\n有 " + failed + " 部作品的音频加载失败，重新打开可重试。";
  return {
    type: "playlist",
    title: playlistName(p),
    artist: cut(p.user_name, 120),
    overview: overview.slice(0, 2000),
    poster: tracks.length ? tracks[0].poster : (unique.length ? cover(unique[0], true) : ""),
    tracks,
    playable: tracks.some((t) => t.playable),
  };
}

harbor.handle("getDetail", async ({ id }) => {
  await ready;
  const parsed = parseId(id);
  if (parsed.kind === "playlist") return playlistDetail(parsed.id);
  const gen = generation;
  const account = configured() && !authError
    ? accountRequest("/api/work/" + encodeURIComponent(parsed.id)).catch(() => null)
    : Promise.resolve(null);
  // Public data is independent of login, so a failed login cannot prevent opening a work.
  const [publicWork, data] = await Promise.all([getWork(parsed.id), getTracks(parsed.id)]);
  let privateWork = null;
  if (configured() && !authError) {
    privateWork = await Promise.race([
      account,
      new Promise((resolve) => setTimeout(() => resolve(null), 2500)),
    ]);
  }
  const w = publicWork;
  const own = gen === generation && privateWork && String(privateWork.id) === String(w.id) ? privateWork : null;
  const tags = list(w.tags).map((t) => t && ((t.i18n && t.i18n["zh-cn"] && t.i18n["zh-cn"].name) || t.name)).filter(Boolean);
  const vas = list(w.vas).map((v) => v && v.name).filter(Boolean);
  const parts = [];
  if (w.source_id) parts.push("编号：" + w.source_id);
  if (circleName(w)) parts.push("社团：" + circleName(w));
  if (vas.length) parts.push("声优：" + vas.join("、"));
  if (w.release) parts.push("发售日期：" + w.release);
  if (tags.length) parts.push("标签：" + tags.join("、"));
  parts.push(data.tracks.length ? "音频：" + data.tracks.length + " 条" : "这部作品没有可播放的音频。");
  if (own && PROGRESS[own.progress]) parts.push("我的状态：" + PROGRESS[own.progress]);
  const tracks = toTracks(w, data);
  return {
    type: "album",
    title: cut(w.title, 120) || "未命名作品",
    artist: circleName(w),
    year: yearOf(w),
    poster: cover(w, false),
    overview: Array.from(parts.join("\n")).join("").slice(0, 2000),
    genres: tags.slice(0, 8).map((t) => cut(t, 24)),
    rating: Number(w.rate_average_2dp) > 0 ? cut(Number(w.rate_average_2dp).toFixed(1), 8) : "",
    releaseDate: cut(w.release, 40),
    url: "https://asmr.one/work/" + w.id,
    tracks,
    playable: tracks.some((t) => t.playable),
  };
});

harbor.handle("getPlayInfo", async ({ id }) => {
  await ready;
  const parsed = parseId(id);
  if (parsed.kind === "playlist") {
    const detail = await playlistDetail(parsed.id);
    const first = detail.tracks.find((t) => t.playable);
    if (!first) throw error("这个播放列表没有可播放的音频");
    const parsedFirst = parseId(first.id);
    parsed.kind = "track";
    parsed.id = parsedFirst.id;
    parsed.track = parsedFirst.track;
  }
  let data = await getTracks(parsed.id);
  let track = parsed.kind === "album" ? data.tracks.find((t) => t.url || t.low || t.download) : data.tracks.find((t) => t.id === parsed.track);
  if (!track || !(track.url || track.low || track.download)) {
    data = await getTracks(parsed.id, true);
    track = parsed.kind === "album" ? data.tracks.find((t) => t.url || t.low || t.download) : data.tracks.find((t) => t.id === parsed.track);
  }
  if (!track) throw error("没有找到可播放的音频");
  const primary = track.url || track.low || track.download;
  if (!primary) throw error("没有播放地址");
  const result = { type: "audio", url: primary };
  if (track.url && track.low && track.url !== track.low) {
    result.lines = [
      { id: "original", label: "原始音质" },
      { id: "low", label: "省流音质", url: track.low },
    ];
  }
  return result;
});

function subtitleCandidates(track, subtitles) {
  const title = track.title.toLowerCase();
  const stem = baseName(track.title).toLowerCase();
  const out = [];
  for (const sub of subtitles) {
    const name = sub.title.toLowerCase();
    const subStem = baseName(sub.title).toLowerCase();
    let score = 0;
    if (subStem === title) score = 100;
    else if (subStem === stem) score = 90;
    else if (subStem.replace(/\.(wav|flac|mp3|m4a|mp4|ogg|aac|opus)$/i, "") === stem) score = 80;
    if (!score) continue;
    if (sub.folder === track.folder) score += 20;
    out.push({ sub, score });
  }
  return out.sort((a, b) => b.score - a.score).map((x) => x.sub);
}
function subtitleText(s) {
  return String(s || "")
    .replace(/<[^>]*>/g, "")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&")
    .trim();
}
function timeSeconds(value) {
  const parts = String(value).replace(",", ".").split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return NaN;
  return parts.reduce((sum, n) => sum * 60 + n, 0);
}
function parseSubtitles(text) {
  const source = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = [];
  function add(content, start) {
    const clean = subtitleText(content);
    if (!clean || !Number.isFinite(start) || start < 0 || start > 86400) return;
    let rest = clean.replace(/\s+/g, " ");
    while (rest && lines.length < 500) {
      const piece = cut(rest, 200);
      lines.push({ text: piece, start });
      rest = rest.slice(piece.length).trim();
    }
  }
  if (source.includes("-->")) {
    const rows = source.split("\n");
    for (let i = 0; i < rows.length && lines.length < 500; i++) {
      const m = rows[i].match(/^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->/);
      if (!m) continue;
      const start = timeSeconds(m[1]);
      const content = [];
      while (i + 1 < rows.length && rows[i + 1].trim() !== "") content.push(rows[++i]);
      add(content.join(" "), start);
    }
  } else {
    const offsetMatch = source.match(/\[offset:\s*([+-]?\d+)\s*\]/i);
    const offset = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0;
    for (const row of source.split("\n")) {
      const tags = Array.from(row.matchAll(/\[(\d+:\d{1,2}(?:[.:]\d{1,3})?)\]/g));
      if (!tags.length) continue;
      const content = row.replace(/\[\d+:\d{1,2}(?:[.:]\d{1,3})?\]/g, "");
      for (const tag of tags) {
        const parts = tag[1].split(":");
        const seconds = Number(parts[0]) * 60 + Number(parts[1].replace(":", "."));
        add(content, Math.max(0, seconds + offset));
      }
      if (lines.length >= 500) break;
    }
  }
  return lines.sort((a, b) => a.start - b.start).slice(0, 500);
}

harbor.handle("getLyrics", async ({ id }) => {
  try {
    await ready;
    const parsed = parseId(id);
    if (parsed.kind !== "track") return { lines: [] };
    const data = await getTracks(parsed.id);
    const track = data.tracks.find((t) => t.id === parsed.track);
    if (!track) return { lines: [] };
    const candidates = subtitleCandidates(track, data.subtitles);
    let attempts = 0;
    for (const sub of candidates) {
      if (sub.size > 5 * 1024 * 1024) continue;
      for (const url of sub.urls) {
        if (url.length > 2000) continue;
        if (++attempts > 3) return { lines: [] };
        try {
          const text = await harbor.call("httpGet", { url, timeoutMs: 4000 });
          const lines = parseSubtitles(text);
          if (lines.length) return { lines };
        } catch (_) {}
      }
    }
  } catch (_) {}
  return { lines: [] };
});

harbor.handle("search", async ({ query }) => {
  await ready;
  const q = String(query || "").trim();
  if (!q) return { items: [] };
  const data = await publicGet(searchPath(q, {
    order: "create_date", sort: "desc", page: 1, pageSize: 16, subtitle: 0, includeTranslationWorks: true,
  }));
  return { items: cards(data && data.works).slice(0, 16) };
});

async function actionWork(item) {
  if (!item) throw error("请选择一部作品");
  const parsed = parseId(item.id);
  if (parsed.kind === "playlist") throw error("请在具体作品上使用这个操作");
  return parsed.id;
}
async function ownedPlaylists() {
  const data = await accountRequest("/api/playlist/get-playlists" + qs({ page: 1, pageSize: 100, filterBy: "owned" }));
  const first = list(data && data.playlists);
  const info = pageInfo(data, first.length, 1, 100);
  if (info.hasMore) {
    const next = await accountRequest("/api/playlist/get-playlists" + qs({ page: 2, pageSize: 100, filterBy: "owned" }));
    first.push(...list(next && next.playlists));
  }
  return first.filter((p) => p && p.id != null);
}

harbor.handle("getActionForm", async ({ actionId, item }) => {
  await ready;
  const id = await actionWork(item);
  if (!configured()) {
    return { description: "登录可选。请先在 asmr.one 插件设置中登录，再使用账号功能。", fields: [] };
  }
  if (actionId === "mark") {
    let current = "marked";
    try {
      const w = await accountRequest("/api/work/" + encodeURIComponent(id));
      if (w && PROGRESS[w.progress]) current = w.progress;
    } catch (e) {
      if (e.needLogin) throw e;
    }
    return {
      description: "设置这部作品在 asmr.one 账号中的状态",
      fields: [{
        id: "progress", type: "select", label: "收听状态", value: current,
        options: Object.keys(PROGRESS).map((key) => ({ id: key, label: PROGRESS[key] }))
          .concat([{ id: "remove", label: "移除标记" }]),
      }],
    };
  }
  if (actionId === "add-playlist" || actionId === "remove-playlist") {
    const playlists = await ownedPlaylists();
    if (!playlists.length) {
      await notify("账号中还没有播放列表，可以先在 asmr.one 上创建", "error");
      return { fields: [] };
    }
    // Form option IDs must be simple identifiers.
    const options = playlists.slice(0, 200).map((p, i) => ({
      id: /^[a-zA-Z0-9_-]{1,32}$/.test(String(p.id)) ? String(p.id) : "choice-" + i,
      label: cut(playlistName(p), 24),
    }));
    for (let i = 0; i < options.length; i++) {
      pendingChoices.set(actionId + ":" + id + ":" + options[i].id, String(playlists[i].id));
    }
    return {
      description: actionId === "add-playlist" ? "加入 asmr.one 账号中的播放列表" : "从 asmr.one 账号中的播放列表移除",
      fields: [{ id: "playlist", type: "select", label: "播放列表", value: options[0].id, options }],
    };
  }
  return { fields: [] };
});
const pendingChoices = new Map();

harbor.on("cardMenu", async (payload) => {
  if (!payload || !payload.values) return;
  try {
    await ready;
    const id = await actionWork(payload.item);
    const values = payload.values;
    if (payload.actionId === "mark") {
      if (values.progress === "remove") {
        await accountRequest("/api/review" + qs({ work_id: Number(id) }), { method: "httpDelete" });
        await notify("已移除 asmr.one 标记");
      } else if (PROGRESS[values.progress]) {
        const gen = generation;
        const w = await accountRequest("/api/work/" + encodeURIComponent(id));
        if (gen !== generation) throw error("登录设置已更改，请重试");
        await accountRequest("/api/review", {
          method: "httpPut",
          body: {
            work_id: Number(id),
            rating: w && w.userRating != null ? w.userRating : null,
            review_text: w && w.review_text != null ? w.review_text : "",
            progress: values.progress,
          },
        });
        await notify("已标记为" + PROGRESS[values.progress]);
      } else return;
    } else if (payload.actionId === "add-playlist" || payload.actionId === "remove-playlist") {
      const key = payload.actionId + ":" + id + ":" + values.playlist;
      const playlist = pendingChoices.get(key);
      if (!playlist) throw error("请重新打开菜单选择播放列表");
      const endpoint = payload.actionId === "add-playlist" ? "add-works-to-playlist" : "remove-works-from-playlist";
      await accountRequest("/api/playlist/" + endpoint, {
        method: "httpPost", body: { id: playlist, works: [Number(id)] },
      });
      await notify(payload.actionId === "add-playlist" ? "已加入播放列表" : "已从播放列表移除");
    } else return;
    if (state.groupId !== "public") await reload();
  } catch (e) {
    await notify((e && e.message) || "操作失败，请重试", "error");
  }
});

harbor.on("filter", (payload) => {
  if (!payload) return;
  const ids = list(payload.ids);
  let selected = ids.find((id) => GROUPS.some((g) => g.filters.some((f) => f.id === id)));
  let group = GROUPS.find((g) => g.id === payload.groupId);
  if (!group && selected) group = GROUPS.find((g) => g.filters.some((f) => f.id === selected));
  if (!group) group = GROUPS.find((g) => g.id === state.groupId) || GROUPS[0];
  if (!selected || !group.filters.some((f) => f.id === selected)) selected = group.filters[0].id;
  return load({
    groupId: group.id,
    filterId: selected,
    query: String(payload.query || "").trim().slice(0, 500),
    page: Math.max(1, Math.floor(Number(payload.page) || 1)),
    sortId: SORTS.some((s) => s.id === payload.sortId) ? payload.sortId : state.sortId,
    order: payload.order === "asc" ? "asc" : payload.order === "desc" ? "desc" : state.order,
    retryAuth: true,
  });
});

let settingsChain = Promise.resolve();
harbor.on("settings", (payload) => {
  const values = payload && payload.values;
  if (!values) return;
  const run = async () => {
    await ready;
    const username = typeof values.username === "string" ? values.username.trim() : "";
    const password = typeof values.password === "string" ? values.password : "";
    generation++;
    config = { username, password, token: "" };
    session = null;
    authPromise = null;
    authError = "";
    playlistCache.clear();
    pendingChoices.clear();
    requestSeq++;
    try {
      await save();
    } catch (_) {
      await notify("无法保存 asmr.one 设置", "error");
    }
    publishSettings();
    if (!username && !password) {
      if (state.groupId !== "public") {
        state = { ...state, groupId: "public", filterId: "latest", query: "", page: 1, items: [] };
      }
      await reload();
      await notify("已切换到游客模式");
      return;
    }
    // Refresh the public catalog immediately, independently of authentication.
    const publicReload = state.groupId === "public" ? reload() : Promise.resolve();
    if (state.groupId !== "public") {
      state = { ...state, items: [], status: "loading" };
      publish();
    }
    try {
      const current = await login(true);
      await notify("已登录 asmr.one：" + current.name);
    } catch (_) {}
    if (state.groupId !== "public") await reload();
    await publicReload;
  };
  settingsChain = settingsChain.catch(() => {}).then(run);
  return settingsChain;
});

harbor.on("show", (payload) => {
  if (!payload) return;
  if (payload.slot === "settings") return publishSettings();
  if (payload.slot !== "page") return;
  if (state.status === "error") return reload();
  publish();
});

harbor.register({
  sidebar: { label: "asmr.one", icon: "headphones" },
  page: { title: "asmr.one" },
  settings: { title: "asmr.one 账号" },
  search: { title: "asmr.one" },
  cardMenu: [
    { id: "mark", label: "标记到 asmr.one", scope: "plugin", dynamic: true },
    { id: "add-playlist", label: "加入 asmr.one 播放列表", scope: "plugin", dynamic: true },
    { id: "remove-playlist", label: "移出 asmr.one 播放列表", scope: "plugin", dynamic: true },
  ],
});

let resolveReady;
const ready = new Promise((resolve) => { resolveReady = resolve; });
(async () => {
  const saved = await harbor.call("storageGet").catch(() => null);
  if (saved && typeof saved === "object") {
    config = {
      username: typeof saved.username === "string" ? saved.username : "",
      password: typeof saved.password === "string" ? saved.password : "",
      token: typeof saved.token === "string" ? saved.token : "",
    };
  }
  resolveReady();
  publishSettings();
  load({});
  if (configured()) login(false).catch(() => {});
})();
