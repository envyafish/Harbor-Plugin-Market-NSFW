/**
 * 黄果短剧 for Harbor.
 *
 * 列表、详情、分集、播放和下载都走站点的公开 JSON 接口。封面在 CDN 上是 AES-128-CBC
 * 加密的字节，Harbor 的图片代理看不了，所以用 httpGet 的 base64 取回来，本地解密、
 * 缩图后再以 data URL 交给 Harbor 显示。PNG/JPEG 封面优先走原站的 WebP 地址，体积更小。
 */

const API = "https://huangguoai.com";
const IMAGE_BASE = "https://pic.efzstic.cn";
const WEBP_BASE = "https://new2.efzstic.cn";
/** 原站 cdn.webp.hosts：这些域名下的封面可生成 WebP 候选地址。 */
const IMAGE_HOSTS = new Set([
  "pic.efzstic.cn",
  "new.efzstic.cn",
  "image.efzstic.cn",
  "pic.aluxvl.cn",
  "huangguoai.com",
]);
const PAGE_SIZE = 20;
const RANDOM_PAGE_SIZE = 39;

/** 与站点 crypto-image-protocol.js 一致的 AES-128-CBC 密钥与 IV（PKCS#7 填充），所有封面共用。 */
const COVER_KEY = "f5d965df75336270";
const COVER_IV = "97b60394abc2fbe1";
const COVER_WIDTH = 360;
const COVER_MAX_CHARS = 380000;
const COVER_WORKERS = 8;
const COVER_CACHE_LIMIT = 240;

// 原站的顶部导航作为分组，频道页自己的标签作为筛选。
// 「AI换脸」「AI魔改」原站已下线（接口 410）；只存在于后台配置里的旧排序入口也不再列出。
const GROUPS = [
  {
    id: "home",
    label: "首页",
    filters: [
      { id: "home-latest", label: "最近上新", kind: "homeLatest" },
      { id: "home-featured", label: "热门推荐", kind: "homeRecommend" },
    ],
  },
  {
    id: "original",
    label: "黄果原创",
    filters: [
      { id: "original-all", label: "全部原创", kind: "original" },
      { id: "original-manju", label: "原创漫剧", kind: "original", cateId: 25 },
      { id: "original-duanju", label: "原创短剧", kind: "original", cateId: 24 },
    ],
  },
  {
    id: "duanju",
    label: "AI短剧",
    filters: [
      { id: "duanju-latest", label: "最近更新", kind: "category", route: "ai-duanju", sort: "latest" },
      { id: "duanju-hot", label: "当前热播", kind: "category", route: "ai-duanju", sort: "hot_window" },
      { id: "duanju-random", label: "精选推荐", kind: "categoryRandom", route: "ai-duanju" },
    ],
  },
  {
    id: "manju",
    label: "AI漫剧",
    filters: [
      { id: "manju-latest", label: "最近更新", kind: "category", route: "ai-manju", sort: "latest" },
      { id: "manju-hot", label: "当前热播", kind: "category", route: "ai-manju", sort: "hot_window" },
      { id: "manju-random", label: "精选推荐", kind: "categoryRandom", route: "ai-manju" },
    ],
  },
  {
    id: "ranks",
    label: "排行榜",
    filters: [
      { id: "rank-hot", label: "热播榜", kind: "rank", route: "hot" },
      { id: "rank-recommend", label: "推荐榜", kind: "rank", route: "recommend" },
      { id: "rank-potential", label: "飙升榜", kind: "rank", route: "potential" },
    ],
  },
];

let filterId = "home-latest";
let query = "";
let page = 1;
let rows = [];
let total = 0;
let hasMore = false;
let status = "loading";
let errorText = "";
let started = false;
let requestGen = 0;

const coverCache = new Map();
const coverPending = new Map();

/* ── 小工具 ─────────────────────────────────────────────── */

function findFilter(id) {
  for (const group of GROUPS) {
    const filter = group.filters.find((entry) => entry.id === id);
    if (filter) return filter;
  }
  return null;
}

function groupOfFilter(id) {
  for (const group of GROUPS) {
    if (group.filters.some((entry) => entry.id === id)) return group;
  }
  return GROUPS[0];
}

function pageSizeFor(filter) {
  return filter && filter.kind === "categoryRandom" ? RANDOM_PAGE_SIZE : PAGE_SIZE;
}

function textOf(value, max) {
  const text = String(value == null ? "" : value).trim();
  return text.slice(0, max);
}

function yearOf(value) {
  const match = String(value == null ? "" : value).match(/(?:19|20)\d{2}/);
  if (!match) return 0;
  const year = Number(match[0]);
  return year >= 1888 && year <= 2100 ? year : 0;
}

function coverOf(item) {
  const raw = item && typeof item.cover === "string" ? item.cover.trim() : "";
  if (!raw) return "";
  let url = raw;
  if (url.startsWith("//")) url = "https:" + url;
  else if (url.startsWith("/")) url = IMAGE_BASE + url;
  if (url.startsWith("http://")) url = "https://" + url.slice(7);
  return url.startsWith("https://") ? canonicalCoverUrl(url.slice(0, 2000)) : "";
}

// 原站详情与随机页返回的封面带 auth_key 签名，必须保留 query；签名过期时再回退无签名地址。
function canonicalCoverUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return String(url == null ? "" : url).split("#")[0];
  }
}

function unsignedCoverUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return String(url == null ? "" : url).split("#")[0].split("?")[0];
  }
}

function ratingOf(item) {
  const score = Number(item && item.score);
  return Number.isFinite(score) && score > 0 ? String(score) : "";
}

function badgeOf(item) {
  const count = Number(item && item.episode_count);
  if (Number.isFinite(count) && count > 0) return count + "集";
  if (item && item.is_finished === true) return "完结";
  return textOf(item && item.badge, 8);
}

function cardOf(item) {
  const id = item && (item.id != null ? item.id : item.video_id);
  return {
    id: String(id == null ? "" : id),
    title: textOf(item && item.title, 80),
    cover: coverOf(item),
    coverData: "",
    rating: ratingOf(item),
    year: yearOf(item && (item.created_at || item.play_at || item.new_at)),
    badge: badgeOf(item),
  };
}

function publicCard(card) {
  return {
    id: card.id,
    title: card.title,
    poster: card.coverData || "",
    open: "plugin",
    rating: card.rating,
    year: card.year || 0,
    badge: card.badge,
    playable: true,
  };
}

/* ── 接口 ───────────────────────────────────────────────── */

async function getJson(path) {
  const text = await harbor.call("httpGet", { url: API + path });
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("接口返回异常");
  }
  if (!payload || payload.status !== 1) {
    throw new Error(textOf(payload && payload.msg, 120) || "请求失败");
  }
  return payload.data && typeof payload.data === "object" ? payload.data : {};
}

async function postJson(path, body) {
  const text = await harbor.call("httpPost", {
    url: API + path,
    body: JSON.stringify(body || {}),
  });
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("接口返回异常");
  }
  if (!payload || payload.status !== 1) {
    throw new Error(textOf(payload && payload.msg, 120) || "请求失败");
  }
  return payload.data && typeof payload.data === "object" ? payload.data : {};
}

/* ── 封面：取密文、解密、缩图 ───────────────────────────── */

function base64ToBytes(base64) {
  const clean = String(base64 == null ? "" : base64).replace(/\s+/g, "");
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function imageType(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return "image/webp";
  }
  return "";
}

function textBytes(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

const AES = (() => {
  const mul = (a, b) => {
    let result = 0;
    for (let i = 0; i < 8; i += 1) {
      if (b & 1) result ^= a;
      const high = a & 0x80;
      a = (a << 1) & 0xff;
      if (high) a ^= 0x1b;
      b >>= 1;
    }
    return result;
  };
  const xtime = (a) => ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
  const sbox = new Uint8Array(256);
  const invert = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    let inverse = 0;
    if (i !== 0) {
      for (let j = 1; j < 256; j += 1) {
        if (mul(i, j) === 1) {
          inverse = j;
          break;
        }
      }
    }
    let rotated = inverse;
    let sum = inverse;
    for (let k = 0; k < 4; k += 1) {
      rotated = ((rotated << 1) | (rotated >> 7)) & 0xff;
      sum ^= rotated;
    }
    const value = sum ^ 0x63;
    sbox[i] = value;
    invert[value] = i;
  }
  const m9 = new Uint8Array(256);
  const m11 = new Uint8Array(256);
  const m13 = new Uint8Array(256);
  const m14 = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    const x2 = xtime(i);
    const x4 = xtime(x2);
    const x8 = xtime(x4);
    m9[i] = x8 ^ i;
    m11[i] = x8 ^ x2 ^ i;
    m13[i] = x8 ^ x4 ^ i;
    m14[i] = x8 ^ x4 ^ x2;
  }
  const expand = (key) => {
    const words = new Uint8Array(176);
    words.set(key);
    let rcon = 1;
    for (let i = 16; i < 176; i += 4) {
      let a = words[i - 4];
      let b = words[i - 3];
      let c = words[i - 2];
      let d = words[i - 1];
      if (i % 16 === 0) {
        const head = a;
        a = sbox[b] ^ rcon;
        b = sbox[c];
        c = sbox[d];
        d = sbox[head];
        rcon = xtime(rcon);
      }
      words[i] = words[i - 16] ^ a;
      words[i + 1] = words[i - 15] ^ b;
      words[i + 2] = words[i - 14] ^ c;
      words[i + 3] = words[i - 13] ^ d;
    }
    return words;
  };
  const addRoundKey = (state, words, round) => {
    for (let i = 0; i < 16; i += 1) state[i] ^= words[round * 16 + i];
  };
  const invShiftRows = (state) => {
    for (let row = 1; row < 4; row += 1) {
      for (let step = 0; step < row; step += 1) {
        const last = state[row + 12];
        state[row + 12] = state[row + 8];
        state[row + 8] = state[row + 4];
        state[row + 4] = state[row];
        state[row] = last;
      }
    }
  };
  const invMixColumns = (state) => {
    for (let column = 0; column < 4; column += 1) {
      const i = column * 4;
      const a = state[i];
      const b = state[i + 1];
      const c = state[i + 2];
      const d = state[i + 3];
      state[i] = m14[a] ^ m11[b] ^ m13[c] ^ m9[d];
      state[i + 1] = m9[a] ^ m14[b] ^ m11[c] ^ m13[d];
      state[i + 2] = m13[a] ^ m9[b] ^ m14[c] ^ m11[d];
      state[i + 3] = m11[a] ^ m13[b] ^ m9[c] ^ m14[d];
    }
  };
  const decryptBlock = (input, offset, output, keys) => {
    const state = output.subarray(offset, offset + 16);
    for (let i = 0; i < 16; i += 1) state[i] = input[offset + i] ^ keys[160 + i];
    for (let round = 9; round >= 1; round -= 1) {
      invShiftRows(state);
      for (let i = 0; i < 16; i += 1) state[i] = invert[state[i]];
      addRoundKey(state, keys, round);
      invMixColumns(state);
    }
    invShiftRows(state);
    for (let i = 0; i < 16; i += 1) state[i] = invert[state[i]];
    addRoundKey(state, keys, 0);
  };
  return { expand, decryptBlock };
})();

function aesDecrypt(encrypted, key, iv) {
  if (!encrypted || encrypted.length === 0 || encrypted.length % 16 !== 0) return null;
  const keys = AES.expand(textBytes(key));
  const vector = textBytes(iv);
  const out = new Uint8Array(encrypted.length);
  let previous = vector;
  for (let offset = 0; offset < encrypted.length; offset += 16) {
    AES.decryptBlock(encrypted, offset, out, keys);
    for (let i = 0; i < 16; i += 1) out[offset + i] ^= previous[i];
    previous = encrypted.subarray(offset, offset + 16);
  }
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 16) return out;
  for (let i = out.length - pad; i < out.length; i += 1) {
    if (out[i] !== pad) return out;
  }
  return out.subarray(0, out.length - pad);
}

let coverKeyPromise = null;

function getCoverKey() {
  if (!coverKeyPromise) {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle) {
      coverKeyPromise = Promise.reject(new Error("当前环境不支持图片解密"));
    } else {
      coverKeyPromise = subtle.importKey(
        "raw",
        textBytes(COVER_KEY),
        { name: "AES-CBC" },
        false,
        ["decrypt"],
      ).catch((error) => {
        coverKeyPromise = null;
        throw error;
      });
    }
  }
  return coverKeyPromise;
}

async function decryptCoverBytes(encrypted) {
  if (!encrypted || encrypted.length < 32) return null;
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle && encrypted.length % 16 === 0) {
    try {
      const key = await getCoverKey();
      const plain = await subtle.decrypt(
        { name: "AES-CBC", iv: textBytes(COVER_IV) },
        key,
        encrypted,
      );
      return new Uint8Array(plain);
    } catch {
      // Web Crypto 不可用或密文异常时，退回脚本里的 AES 实现。
    }
  }
  return aesDecrypt(encrypted, COVER_KEY, COVER_IV);
}

function webpCoverUrl(url) {
  try {
    const parsed = new URL(url);
    if (!/\.(jpe?g|png|bmp)$/i.test(parsed.pathname)) return "";
    if (parsed.pathname.indexOf("/static/") === 0) return "";
    if (parsed.origin === API && parsed.pathname.indexOf("/upload/") === 0) return "";
    if (!IMAGE_HOSTS.has(parsed.hostname.toLowerCase())) return "";
    return WEBP_BASE + parsed.pathname + ".webp";
  } catch {
    return "";
  }
}

function coverCandidates(url) {
  const candidates = [];
  const webp = webpCoverUrl(url);
  if (webp) candidates.push(webp);
  candidates.push(url);
  try {
    const parsed = new URL(url);
    if (IMAGE_HOSTS.has(parsed.hostname.toLowerCase())) {
      const fallback = WEBP_BASE + parsed.pathname;
      if (candidates.indexOf(fallback) < 0) candidates.push(fallback);
    }
    if (parsed.search) {
      const unsigned = unsignedCoverUrl(url);
      if (candidates.indexOf(unsigned) < 0) candidates.push(unsigned);
    }
  } catch {
    // 地址解析失败时只保留已经收集到的候选。
  }
  return candidates;
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("封面解码失败"));
    };
    image.src = url;
  });
}

async function shrinkImage(bytes) {
  const type = imageType(bytes);
  if (!type) return "";
  const image = await loadImage(new Blob([bytes], { type }));
  const width = Math.max(1, image.naturalWidth || COVER_WIDTH);
  const height = Math.max(1, image.naturalHeight || width);
  const targetWidth = Math.min(COVER_WIDTH, width);
  const targetHeight = Math.max(1, Math.round((height * targetWidth) / width));
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext("2d");
  if (!context) return "";
  context.drawImage(image, 0, 0, targetWidth, targetHeight);
  const data = canvas.toDataURL("image/jpeg", 0.66);
  return data.length <= COVER_MAX_CHARS ? data : "";
}

async function fetchCoverBytes(url) {
  const base64 = await harbor.call("httpGet", { url, responseType: "base64" });
  const bytes = base64ToBytes(base64);
  if (!bytes || bytes.length < 32) return null;
  if (imageType(bytes)) return bytes;
  return decryptCoverBytes(bytes);
}

async function decodeCover(url) {
  if (!/^https?:\/\//.test(url)) return "";
  const candidates = coverCandidates(url);
  for (const candidate of candidates) {
    try {
      const bytes = await fetchCoverBytes(candidate);
      if (!bytes) continue;
      const data = await shrinkImage(bytes);
      if (data) return data;
    } catch {
      // WebP 失败时继续试原图。
    }
  }
  return "";
}

function requestCover(url) {
  const key = canonicalCoverUrl(url);
  if (!key) return Promise.resolve("");
  const cached = coverCache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = coverPending.get(key);
  if (pending) return pending;
  const job = decodeCover(key).then(
    (data) => {
      coverCache.set(key, data);
      coverPending.delete(key);
      if (coverCache.size > COVER_CACHE_LIMIT) {
        const oldest = coverCache.keys().next().value;
        if (oldest !== undefined) coverCache.delete(oldest);
      }
      return data;
    },
    () => {
      coverCache.set(key, "");
      coverPending.delete(key);
      return "";
    },
  );
  coverPending.set(key, job);
  return job;
}

/* ── 列表 ───────────────────────────────────────────────── */

function publish() {
  harbor.setLibrary({
    groups: GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      filters: group.filters.map((filter) => ({ id: filter.id, label: filter.label })),
    })),
    activeFilterId: filterId,
    activeGroupId: groupOfFilter(filterId).id,
    items: rows.map(publicCard),
    status,
    error: errorText,
    searchable: true,
    query,
    views: ["poster", "list"],
    page,
    pageSize: pageSizeFor(findFilter(filterId)),
    total,
    hasMore,
  });
}

function listPath() {
  const filter = findFilter(filterId);
  if (!filter) return "/api/home/latest?page=" + page;
  switch (filter.kind) {
    case "homeLatest":
      return "/api/home/latest?page=" + page;
    case "homeRecommend":
      return "/api/home/recommends?page=" + page;
    case "rank":
      return "/api/ranks/" + filter.route;
    case "category":
      return (
        "/api/videos/category/" + filter.route +
        "?sort=" + (filter.sort || "latest") +
        "&page=" + page + "&size=" + PAGE_SIZE
      );
    case "original":
      return (
        "/api/videos?is_original=1" +
        (filter.cateId ? "&cate_id=" + filter.cateId : "") +
        "&page=" + page + "&size=" + PAGE_SIZE
      );
    default:
      return "/api/home/latest?page=" + page;
  }
}

function decodeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

// 频道页的「精选推荐」不走公开 JSON（sort=random 需要站点的加密请求），
// 但服务端已经把该面板渲染在 /{频道}/random/ 的 HTML 里，这里只解析面板里的卡片。
function parseRandomPage(html) {
  const source = String(html == null ? "" : html);
  const panelAt = source.indexOf('data-channel-panel="random"');
  if (panelAt < 0) throw new Error("列表返回异常");
  const totalMatch = source.slice(panelAt, panelAt + 400).match(/data-panel-total="(\d+)"/);
  const pagerAt = source.indexOf('class="hg-channel-pager"', panelAt);
  const panel = source.slice(panelAt, pagerAt > panelAt ? pagerAt : source.length);
  const items = [];
  const seen = new Set();
  for (const chunk of panel.split('<div class="hg-drama-card"').slice(1)) {
    const idMatch = chunk.match(/^[^>]*data-track-item-id="([^"]+)"/);
    if (!idMatch) continue;
    const id = idMatch[1].trim();
    if (!/^\d{1,12}$/.test(id) || seen.has(id)) continue;
    const titleMatch = chunk.match(/^[^>]*data-track-title="([^"]*)"/);
    const title = decodeHtml(titleMatch ? titleMatch[1] : "");
    if (!title) continue;
    const coverMatch = chunk.match(/<img[^>]*\bdata-src="([^"]+)"/);
    const scoreMatch = chunk.match(/class="hg-drama-card__score">\s*([\d.]+)/);
    const episodeMatch = chunk.match(/class="hg-drama-card__episode">\s*([^<]+)</);
    seen.add(id);
    items.push({
      id,
      title,
      cover: decodeHtml(coverMatch ? coverMatch[1] : ""),
      score: scoreMatch ? Number(scoreMatch[1]) : 0,
      badge: episodeMatch ? decodeHtml(episodeMatch[1]).trim() : "",
    });
  }
  if (!items.length) throw new Error("列表返回异常");
  return { items, total: totalMatch ? Number(totalMatch[1]) : 0 };
}

async function loadList(gen) {
  const filter = findFilter(filterId) || GROUPS[0].filters[0];
  if (filter.kind === "categoryRandom") {
    const path = "/" + filter.route + "/random/" + (page > 1 ? page + "/" : "");
    const html = await harbor.call("httpGet", { url: API + path });
    if (gen !== requestGen) return;
    const data = parseRandomPage(html);
    rows = data.items.map(cardOf).filter((card) => /^[\w.-]{1,80}$/.test(card.id) && card.title);
    total = Number(data.total) || rows.length;
    hasMore = total > page * RANDOM_PAGE_SIZE;
    return;
  }
  const data = await getJson(listPath());
  if (gen !== requestGen) return;
  const items = Array.isArray(data.items) ? data.items : [];
  rows = items.map(cardOf).filter((card) => /^[\w.-]{1,80}$/.test(card.id) && card.title);
  if (filter.kind === "homeLatest" || filter.kind === "homeRecommend") {
    total = Number(data.total) || rows.length;
    hasMore = total > page * (Number(data.size) || PAGE_SIZE);
  } else if (filter.kind === "rank") {
    total = rows.length;
    hasMore = false;
  } else {
    const pagination = data.pagination && typeof data.pagination === "object" ? data.pagination : {};
    total = Number(pagination.total) || rows.length;
    hasMore = Number(pagination.pages) > page;
  }
}

// 明文 /api/search 会 502。建议接口只接受 type 和 q，剧集在 data.content。
function searchPath(keyword) {
  return "/api/search/suggest?type=video&q=" + encodeURIComponent(keyword);
}

async function loadSearch(gen) {
  const keyword = query.trim();
  if (keyword.length < 2 || page > 1) {
    rows = [];
    total = 0;
    hasMore = false;
    return;
  }
  const data = await getJson(searchPath(keyword));
  if (gen !== requestGen) return;
  const items = Array.isArray(data.content) ? data.content : [];
  rows = items.map(cardOf).filter((card) => /^[\w.-]{1,80}$/.test(card.id) && card.title);
  total = rows.length;
  hasMore = false;
}

async function fillCovers(gen) {
  const waiting = rows.filter((row) => row.cover && !row.coverData);
  let cursor = 0;
  let timer = 0;
  const flush = () => {
    timer = 0;
    if (gen === requestGen) publish();
  };
  const schedule = () => {
    if (timer || gen !== requestGen) return;
    timer = setTimeout(flush, 50);
  };
  const worker = async () => {
    while (cursor < waiting.length) {
      if (gen !== requestGen) return;
      const row = waiting[cursor];
      cursor += 1;
      row.coverData = await requestCover(row.cover);
      schedule();
    }
  };
  const workers = [];
  const count = Math.min(COVER_WORKERS, waiting.length);
  for (let i = 0; i < count; i += 1) workers.push(worker());
  await Promise.all(workers);
  if (timer) {
    clearTimeout(timer);
    timer = 0;
  }
  if (gen === requestGen) publish();
}

async function load() {
  const gen = ++requestGen;
  status = "loading";
  errorText = "";
  rows = [];
  total = 0;
  hasMore = false;
  publish();
  try {
    if (query.trim()) await loadSearch(gen);
    else await loadList(gen);
    if (gen !== requestGen) return;
    status = "ready";
  } catch (error) {
    if (gen !== requestGen) return;
    rows = [];
    total = 0;
    hasMore = false;
    status = "error";
    errorText = textOf(error && error.message, 200) || "加载失败";
  }
  if (gen !== requestGen) return;
  publish();
  if (status === "ready" && rows.length > 0) void fillCovers(gen);
}

/* ── 详情与播放 ─────────────────────────────────────────── */

function episodeOverview(rawTitle, index) {
  const text = textOf(rawTitle, 280);
  if (!text) return "";
  if (text === "第" + index + "集") return "";
  if (/^第\s*\d+\s*集$/.test(text)) return "";
  if (text.length < 12) return "";
  return text;
}

async function buildDetail(videoId) {
  const detail = await getJson("/api/videos/" + videoId);
  const cover = await requestCover(coverOf(detail));
  const rawEpisodes = Array.isArray(detail.episodes) ? detail.episodes : [];
  const episodeList = [];
  for (const episode of rawEpisodes) {
    if (!episode || typeof episode !== "object") continue;
    const index = Number(episode.ep_num);
    if (!Number.isFinite(index) || index < 1 || index > 9999) continue;
    if (episode.status === 0) continue;
    const rawTitle = textOf(episode.title, 280);
    episodeList.push({
      id: videoId + "-" + index,
      title: "第" + index + "集",
      index,
      overview: episodeOverview(rawTitle, index),
      poster: "",
      playable: true,
    });
  }
  episodeList.sort((a, b) => a.index - b.index);
  const duration = Number(detail.duration);
  const count = episodeList.length;
  const credits = (Array.isArray(detail.actors) ? detail.actors : [])
    .map((actor) => ({
      name: textOf(actor && actor.name, 80),
      role: "演员",
      poster: "",
    }))
    .filter((credit) => credit.name);
  return {
    title: textOf(detail.title, 120),
    year: yearOf(detail.created_at) || undefined,
    overview: textOf(detail.description, 2000),
    poster: cover,
    rating: ratingOf(detail),
    genres: (Array.isArray(detail.tags) ? detail.tags : [])
      .map((tag) => textOf(tag, 24))
      .filter((tag, index, all) => tag && all.indexOf(tag) === index)
      .slice(0, 8),
    runtime: Number.isFinite(duration) && duration > 0 ? Math.round(duration / 60) + "分钟" : "",
    episodes: count > 0 ? (detail.is_finished ? "全 " + count + " 集" : "更新至 " + count + " 集") : "",
    episodeList,
    regions: [],
    languages: [],
    releaseDate: textOf(detail.created_at, 10),
    aka: [],
    credits: credits.slice(0, 20),
    url: API + "/video/" + videoId + "/",
    playable: count > 0,
  };
}

harbor.handle("getDetail", async ({ id }) => {
  const videoId = textOf(id, 12);
  if (!/^\d{1,12}$/.test(videoId)) throw new Error("没有这条的详情");
  try {
    return await buildDetail(videoId);
  } catch (error) {
    throw new Error(textOf(error && error.message, 120) || "没有这条的详情");
  }
});

async function streamUrl(id, missing) {
  const raw = textOf(id, 24);
  const match = raw.match(/^(\d{1,12})(?:-(\d{1,4}))?$/);
  if (!match) throw new Error(missing);
  const videoId = match[1];
  const episode = match[2] ? Number(match[2]) : 1;
  const episodePath = "/api/videos/" + videoId + "/episodes/" + episode + "/playback";
  let data = null;
  try {
    data = await postJson(episodePath, {});
  } catch (error) {
    if (match[2]) throw new Error(textOf(error && error.message, 120) || missing);
    // 没有分集的单条视频走 /api/videos/:id/playback
    try {
      data = await postJson("/api/videos/" + videoId + "/playback", {});
    } catch {
      throw new Error(textOf(error && error.message, 120) || missing);
    }
  }
  const streams = data && data.streams && typeof data.streams === "object" ? data.streams : {};
  const url = textOf(streams.main, 65536) || textOf(streams.hevc, 65536);
  if (!url) throw new Error(missing);
  return url;
}

harbor.handle("getPlayInfo", async ({ id }) => {
  return { url: await streamUrl(id, "没有播放地址") };
});

harbor.handle("getDownloadInfo", async ({ id }) => {
  return { url: await streamUrl(id, "没有下载地址") };
});

/* ── Harbor 全局搜索 ────────────────────────────────────── */

async function fillSearchCovers(cards, budgetMs) {
  const waiting = cards.filter((card) => card.cover);
  const started = Date.now();
  let cursor = 0;
  const worker = async () => {
    while (cursor < waiting.length && Date.now() - started < budgetMs) {
      const card = waiting[cursor];
      cursor += 1;
      card.coverData = await requestCover(card.cover);
    }
  };
  const workers = [];
  const count = Math.min(COVER_WORKERS, waiting.length);
  for (let i = 0; i < count; i += 1) workers.push(worker());
  await Promise.all(workers);
}

harbor.handle("search", async ({ query: keyword }) => {
  const q = textOf(keyword, 40);
  if (q.length < 2) return { items: [] };
  const data = await getJson(searchPath(q));
  const cards = (Array.isArray(data.content) ? data.content : [])
    .map(cardOf)
    .filter((card) => /^[\w.-]{1,80}$/.test(card.id) && card.title)
    .slice(0, 16);
  await fillSearchCovers(cards, 9000);
  return { items: cards.map(publicCard) };
});

/* ── 事件与入口 ─────────────────────────────────────────── */

async function openOnSite(payload) {
  if (!payload || payload.actionId !== "site" || !payload.item) return;
  const id = textOf(payload.item.id, 12);
  if (!/^\d{1,12}$/.test(id)) return;
  await harbor.call("openUrl", { url: API + "/video/" + id + "/" });
}

harbor.on("detailAction", (payload) => {
  void openOnSite(payload);
});

harbor.on("cardMenu", (payload) => {
  void openOnSite(payload);
});

harbor.on("show", (payload) => {
  if (!payload || payload.slot !== "page") return;
  if (!started) {
    started = true;
    void load();
    return;
  }
  publish();
});

harbor.on("filter", (payload) => {
  const id = payload && typeof payload.id === "string" ? payload.id : "";
  if (!id || !findFilter(id)) return;
  const keyword = payload && typeof payload.query === "string" ? payload.query.trim().slice(0, 40) : "";
  const nextPage = payload && typeof payload.page === "number" ? Math.max(1, Math.floor(payload.page)) : 1;
  if (id === filterId && keyword === query && nextPage === page && status !== "error" && started) return;
  filterId = id;
  query = keyword;
  page = nextPage;
  void load();
});

harbor.register({
  sidebar: { label: "黄果短剧", icon: "clapperboard" },
  page: { title: "黄果短剧" },
  search: { title: "黄果短剧" },
  detailActions: [{ id: "site", label: "在原站打开", scope: "plugin" }],
  cardMenu: [{ id: "site", label: "在原站打开", scope: "plugin" }],
});

publish();
