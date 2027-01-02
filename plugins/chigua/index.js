"use strict";

(() => {
  "use strict";

  const PAGE_SIZE = 25;
  const MAIN_BASE = "https://51cg1.com";
  const MIRROR_BASE = "https://chigua.com";
  const ENTRY_BASE = "https://cg51.com";
  const PAGE_HOSTS = ["51cg1.com", "chigua.com"];
  const MEDIA_HOSTS = ["ksfwni.cn", "hiqmu9.top", "weilaiyunfu.xyz"];
  const IMAGE_KEY = "f5d965df75336270";
  const IMAGE_IV = "97b60394abc2fbe1";
  const IMAGE_RAW_LIMIT = 299900;
  const IMAGE_DATA_LIMIT = 400000;

  const SOURCES = [
    { id: "auto", label: "自动选择" },
    { id: "main", label: "主站优先" },
    { id: "mirror", label: "永久地址优先" },
    { id: "entry", label: "官方入口优先" },
  ];
  const SOURCE_IDS = new Set(SOURCES.map((source) => source.id));

  const CATEGORIES = [
    ["wpcz", "今日吃瓜"],
    ["mrdg", "吃瓜榜单"],
    ["rdsj", "热门大瓜"],
    ["bkdg", "必看大瓜"],
    ["whhl", "网红黑料"],
    ["whhj", "网黄合集"],
    ["mrds", "每日大赛"],
    ["ysyl", "成人视频"],
    ["cbdj", "AI成人短剧"],
    ["qghj", "瓜友点播"],
    ["xsxy", "学生校园"],
    ["lldd", "伦理道德"],
    ["hwcg", "海外吃瓜"],
    ["thjx", "探花精选"],
    ["whmx", "明星爆料"],
    ["snsn", "骚男骚女"],
    ["dcbq", "擦边撩骚"],
    ["zzs", "性爱技巧"],
    ["rrcg", "人人吃瓜"],
    ["qubk", "吃瓜看戏"],
    ["ldcg", "领导干部"],
    ["51djc", "51原创短剧"],
    ["cgxw", "吃瓜新闻"],
    ["51by", "51品茶"],
    ["yczq", "51原创"],
    ["sjb", "竞技吃瓜"],
    ["51hd", "往期活动"],
    ["jpll", "软萌甜妹"],
    ["jpdm", "精品动漫"],
  ];
  const FEATURED_IDS = [
    "home", "wpcz", "rdsj", "mrdg", "bkdg", "whhl",
    "whhj", "mrds", "ysyl", "cbdj", "qghj", "xsxy",
  ];

  const filters = new Map();
  filters.set("home", { id: "home", label: "首页", category: "" });
  for (const [id, label] of CATEGORIES) filters.set(id, { id, label, category: id });
  const featuredIds = new Set(FEATURED_IDS);
  const groups = [
    {
      id: "featured",
      label: "精选",
      filters: FEATURED_IDS.filter((id) => filters.has(id)).map((id) => ({
        id,
        label: filters.get(id).label,
      })),
    },
    {
      id: "more",
      label: "更多分类",
      filters: CATEGORIES.filter(([id]) => !featuredIds.has(id)).map(([id, label]) => ({
        id,
        label,
      })),
    },
  ];
  const filterGroups = new Map();
  for (const group of groups) {
    for (const filter of group.filters) filterGroups.set(filter.id, group.id);
  }
  const groupIds = new Set(groups.map((group) => group.id));

  const HOME_ROWS = [
    { title: "最新吃瓜", filter: "home" },
    { title: "热门大瓜", filter: "rdsj" },
    { title: "吃瓜榜单", filter: "mrdg" },
  ];

  const state = {
    source: "auto",
    filter: "home",
    group: "featured",
    query: "",
    page: 1,
    ticket: 0,
    total: 0,
    hasMore: false,
  };
  const entries = new Map();
  const imageCache = new Map();
  const imageTasks = new Map();
  let imageKeyPromise = null;
  let autoBase = "";
  let homeTicket = 0;
  let activeImageTicket = 0;
  let queuedPage = 0;
  let entryPromise = null;
  let entryExpires = 0;
  let entryBase = "";

  const NAMED_ENTITIES = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
    hellip: "…", mdash: "—", ndash: "–", ldquo: "“", rdquo: "”",
    lsquo: "‘", rsquo: "’", middot: "·", bull: "•", times: "×",
    copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»", yen: "¥",
  };

  function decodeEntities(value) {
    return String(value == null ? "" : value).replace(/&(#x[\da-f]+|#\d+|[a-z][a-z0-9]+);/gi, (all, code) => {
      const lower = code.toLowerCase();
      if (lower[0] === "#") {
        const number = lower[1] === "x"
          ? parseInt(lower.slice(2), 16)
          : parseInt(lower.slice(1), 10);
        if (Number.isFinite(number) && number > 0 && number <= 0x10ffff) {
          try {
            return String.fromCodePoint(number);
          } catch {
            return all;
          }
        }
        return all;
      }
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
        ? NAMED_ENTITIES[lower]
        : all;
    });
  }

  function limit(value, max) {
    const text = String(value);
    if (text.length <= max) return text;
    let cut = text.slice(0, max);
    if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
    return cut.replace(/\s+$/, "");
  }

  function plain(value, max) {
    const text = decodeEntities(value == null ? "" : value)
      .replace(/<(?:br|\/p|\/div|\/li)\b[^>]*>/gi, " ")
      .replace(/<[^>]*>/g, " ")
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return max ? limit(text, max) : text;
  }

  function clean(value, max) {
    return max ? limit(plain(value), max) : plain(value);
  }

  function queryText(value) {
    const text = String(value == null ? "" : value)
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return limit(text, 100);
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function findTagEnd(html, start) {
    let quote = "";
    for (let index = start + 1; index < html.length; index++) {
      const char = html[index];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        return index + 1;
      }
    }
    return -1;
  }

  function openingTags(html, tagName) {
    const result = [];
    const pattern = new RegExp("<" + escapeRegExp(tagName) + "(?=[\\s/>])", "gi");
    let match;
    while ((match = pattern.exec(html))) {
      const start = match.index;
      const end = findTagEnd(html, start);
      if (end < 0) break;
      result.push(html.slice(start, end));
      pattern.lastIndex = end;
    }
    return result;
  }

  function attr(tag, name) {
    const pattern = new RegExp(
      "(?:^|\\s)" + escapeRegExp(name) + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))",
      "i",
    );
    const match = pattern.exec(tag);
    if (!match) return "";
    return decodeEntities(match[1] !== undefined ? match[1] : match[2] !== undefined ? match[2] : match[3]);
  }

  function metaValues(html) {
    const values = {};
    for (const tag of openingTags(html, "meta")) {
      const key = (attr(tag, "name") || attr(tag, "property") || attr(tag, "itemprop") || "").toLowerCase();
      if (!key || Object.prototype.hasOwnProperty.call(values, key)) continue;
      values[key] = attr(tag, "content");
    }
    return values;
  }

  function hostAllowed(hostname, roots) {
    const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
    return roots.some((root) => host === root || host.endsWith("." + root));
  }

  function originOf(raw) {
    try {
      const url = new URL(String(raw || ""));
      if (url.protocol !== "https:" && url.protocol !== "http:") return "";
      if (url.username || url.password) return "";
      return url.protocol + "//" + url.host;
    } catch {
      return "";
    }
  }

  function isPageBase(base) {
    try {
      const url = new URL(base);
      return url.protocol === "https:" && !url.username && !url.password &&
        !url.pathname.replace(/\/+$/, "") && !url.search && hostAllowed(url.hostname, PAGE_HOSTS);
    } catch {
      return false;
    }
  }

  function imageUrl(raw, base) {
    if (!raw) return "";
    try {
      const url = new URL(String(raw), base || undefined);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return "";
      if (!hostAllowed(url.hostname, MEDIA_HOSTS)) return "";
      url.protocol = "https:";
      if (url.href.length > 500) return "";
      return url.href;
    } catch {
      return "";
    }
  }

  function videoUrl(raw, base) {
    if (!raw) return "";
    try {
      const url = new URL(String(raw), base || undefined);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return "";
      if (!hostAllowed(url.hostname, MEDIA_HOSTS)) return "";
      if (url.href.length > 65536) return "";
      return url.href;
    } catch {
      return "";
    }
  }

  function asciiBytes(value) {
    const bytes = new Uint8Array(value.length);
    for (let index = 0; index < value.length; index++) bytes[index] = value.charCodeAt(index) & 255;
    return bytes;
  }

  function imageMimeType(bytes) {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return "image/jpeg";
    }
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
      bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
      return "image/png";
    }
    if (bytes.length >= 6) {
      const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
      if (signature === "GIF87a" || signature === "GIF89a") return "image/gif";
    }
    if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 &&
      bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return "image/webp";
    }
    return "";
  }

  function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunk));
    }
    return btoa(binary);
  }

  let aesTables = null;

  function aesXtime(value) {
    return ((value << 1) ^ ((value & 0x80) ? 0x1b : 0)) & 0xff;
  }

  function aesMultiply(left, right) {
    let result = 0;
    let a = left & 0xff;
    let b = right & 0xff;
    while (b) {
      if (b & 1) result ^= a;
      a = aesXtime(a);
      b >>= 1;
    }
    return result;
  }

  function aesPower(value, exponent) {
    let result = 1;
    let base = value;
    let power = exponent;
    while (power) {
      if (power & 1) result = aesMultiply(result, base);
      base = aesMultiply(base, base);
      power >>= 1;
    }
    return result;
  }

  function rotateLeft8(value, count) {
    return ((value << count) | (value >> (8 - count))) & 0xff;
  }

  function getAesTables() {
    if (aesTables) return aesTables;
    const sbox = new Uint8Array(256);
    const invSbox = new Uint8Array(256);
    const mul9 = new Uint8Array(256);
    const mul11 = new Uint8Array(256);
    const mul13 = new Uint8Array(256);
    const mul14 = new Uint8Array(256);
    for (let value = 0; value < 256; value++) {
      const inverse = value ? aesPower(value, 254) : 0;
      const substituted = (
        inverse ^ rotateLeft8(inverse, 1) ^ rotateLeft8(inverse, 2) ^
        rotateLeft8(inverse, 3) ^ rotateLeft8(inverse, 4) ^ 0x63
      ) & 0xff;
      sbox[value] = substituted;
      invSbox[substituted] = value;
      const doubled = aesXtime(value);
      const quadrupled = aesXtime(doubled);
      const octupled = aesXtime(quadrupled);
      mul9[value] = octupled ^ value;
      mul11[value] = octupled ^ doubled ^ value;
      mul13[value] = octupled ^ quadrupled ^ value;
      mul14[value] = octupled ^ quadrupled ^ doubled;
    }
    aesTables = { sbox, invSbox, mul9, mul11, mul13, mul14 };
    return aesTables;
  }

  function aesExpandKey(key, tables) {
    const roundKeys = new Uint8Array(176);
    roundKeys.set(key);
    let roundConstant = 1;
    for (let offset = 16; offset < 176; offset += 4) {
      let b0 = roundKeys[offset - 4];
      let b1 = roundKeys[offset - 3];
      let b2 = roundKeys[offset - 2];
      let b3 = roundKeys[offset - 1];
      if (offset % 16 === 0) {
        const first = b0;
        b0 = tables.sbox[b1] ^ roundConstant;
        b1 = tables.sbox[b2];
        b2 = tables.sbox[b3];
        b3 = tables.sbox[first];
        roundConstant = aesXtime(roundConstant);
      }
      roundKeys[offset] = roundKeys[offset - 16] ^ b0;
      roundKeys[offset + 1] = roundKeys[offset - 15] ^ b1;
      roundKeys[offset + 2] = roundKeys[offset - 14] ^ b2;
      roundKeys[offset + 3] = roundKeys[offset - 13] ^ b3;
    }
    return roundKeys;
  }

  function aesInvShiftRows(state) {
    let a = state[1], b = state[5], c = state[9], d = state[13];
    state[1] = d;
    state[5] = a;
    state[9] = b;
    state[13] = c;
    a = state[2];
    b = state[6];
    c = state[10];
    d = state[14];
    state[2] = c;
    state[6] = d;
    state[10] = a;
    state[14] = b;
    a = state[3];
    b = state[7];
    c = state[11];
    d = state[15];
    state[3] = b;
    state[7] = c;
    state[11] = d;
    state[15] = a;
  }

  function aesDecryptBlock(input, offset, roundKeys, output, tables) {
    const state = new Uint8Array(16);
    state.set(input.subarray(offset, offset + 16));
    for (let index = 0; index < 16; index++) state[index] ^= roundKeys[160 + index];
    for (let round = 9; round >= 1; round--) {
      aesInvShiftRows(state);
      for (let index = 0; index < 16; index++) state[index] = tables.invSbox[state[index]];
      for (let index = 0; index < 16; index++) state[index] ^= roundKeys[round * 16 + index];
      for (let column = 0; column < 4; column++) {
        const at = column * 4;
        const a0 = state[at];
        const a1 = state[at + 1];
        const a2 = state[at + 2];
        const a3 = state[at + 3];
        state[at] = tables.mul14[a0] ^ tables.mul11[a1] ^ tables.mul13[a2] ^ tables.mul9[a3];
        state[at + 1] = tables.mul9[a0] ^ tables.mul14[a1] ^ tables.mul11[a2] ^ tables.mul13[a3];
        state[at + 2] = tables.mul13[a0] ^ tables.mul9[a1] ^ tables.mul14[a2] ^ tables.mul11[a3];
        state[at + 3] = tables.mul11[a0] ^ tables.mul13[a1] ^ tables.mul9[a2] ^ tables.mul14[a3];
      }
    }
    aesInvShiftRows(state);
    for (let index = 0; index < 16; index++) state[index] = tables.invSbox[state[index]];
    for (let index = 0; index < 16; index++) state[index] ^= roundKeys[index];
    output.set(state);
  }

  function decryptAesCbc(cipher, key, iv) {
    if (!cipher.length || cipher.length % 16 !== 0) throw new Error("图片密文长度不正确");
    const tables = getAesTables();
    const roundKeys = aesExpandKey(key, tables);
    const previous = new Uint8Array(iv);
    const plain = new Uint8Array(cipher.length);
    const block = new Uint8Array(16);
    for (let offset = 0; offset < cipher.length; offset += 16) {
      aesDecryptBlock(cipher, offset, roundKeys, block, tables);
      for (let index = 0; index < 16; index++) {
        plain[offset + index] = block[index] ^ previous[index];
      }
      previous.set(cipher.subarray(offset, offset + 16));
    }
    const padding = plain[plain.length - 1];
    if (padding < 1 || padding > 16 || padding > plain.length) throw new Error("图片解密失败");
    for (let index = plain.length - padding; index < plain.length; index++) {
      if (plain[index] !== padding) throw new Error("图片解密失败");
    }
    return plain.subarray(0, plain.length - padding);
  }

  async function getImageKey() {
    if (!imageKeyPromise) {
      const subtle = globalThis.crypto && globalThis.crypto.subtle;
      if (!subtle) {
        imageKeyPromise = Promise.reject(new Error("当前环境不支持图片解密"));
      } else {
        imageKeyPromise = subtle.importKey(
          "raw",
          asciiBytes(IMAGE_KEY),
          { name: "AES-CBC" },
          false,
          ["decrypt"],
        ).catch((error) => {
          imageKeyPromise = null;
          throw error;
        });
      }
    }
    return imageKeyPromise;
  }

  async function decryptImageBytes(encoded) {
    const binary = atob(encoded);
    const cipher = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) cipher[index] = binary.charCodeAt(index);
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (subtle) {
      try {
        const key = await getImageKey();
        const plain = await subtle.decrypt(
          { name: "AES-CBC", iv: asciiBytes(IMAGE_IV) },
          key,
          cipher,
        );
        return new Uint8Array(plain);
      } catch {
        // Fall back to the bundled decryptor when Web Crypto is unavailable.
      }
    }
    return decryptAesCbc(cipher, asciiBytes(IMAGE_KEY), asciiBytes(IMAGE_IV));
  }

  async function inlineImageBytes(bytes) {
    const type = imageMimeType(bytes);
    if (!type) return "";
    if (bytes.length <= IMAGE_RAW_LIMIT) {
      try {
        return "data:" + type + ";base64," + bytesToBase64(bytes);
      } catch {
        return "";
      }
    }
    if (typeof Blob !== "function" || typeof createImageBitmap !== "function" ||
      typeof OffscreenCanvas !== "function") return "";
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(new Blob([bytes], { type }));
      for (const maxSize of [900, 720, 520, 360, 240]) {
        const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
        if (!Number.isFinite(scale) || scale <= 0) continue;
        const canvas = new OffscreenCanvas(
          Math.max(1, Math.round(bitmap.width * scale)),
          Math.max(1, Math.round(bitmap.height * scale)),
        );
        const context = canvas.getContext("2d");
        if (!context) continue;
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.84 });
        if (blob.size <= IMAGE_RAW_LIMIT) {
          return "data:image/jpeg;base64," + bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
        }
      }
    } catch {
      return "";
    } finally {
      if (bitmap && typeof bitmap.close === "function") bitmap.close();
    }
    return "";
  }

  function loadImageData(url, timeout) {
    if (!url) return Promise.resolve("");
    if (imageCache.has(url)) return Promise.resolve(imageCache.get(url));
    if (imageTasks.has(url)) return imageTasks.get(url);
    const ms = Math.max(1000, Math.min(15000, Math.round(Number(timeout) || 7000)));
    const task = (async () => {
      try {
        const encoded = await harbor.call("httpGet", {
          url,
          responseType: "base64",
          timeoutMs: ms,
        });
        if (typeof encoded !== "string" || !encoded) return "";
        const bytes = await decryptImageBytes(encoded);
        const data = await inlineImageBytes(bytes);
        if (data && data.length <= IMAGE_DATA_LIMIT) {
          imageCache.set(url, data);
          if (imageCache.size > 160) imageCache.delete(imageCache.keys().next().value);
          return data;
        }
        return "";
      } catch {
        return "";
      }
    })();
    const pending = task.finally(() => {
      if (imageTasks.get(url) === pending) imageTasks.delete(url);
    });
    imageTasks.set(url, pending);
    return pending;
  }

  function cachedImage(url) {
    return imageCache.get(url) || "";
  }

  async function prefetchImages(urls, deadline, concurrency, onProgress) {
    const queue = [];
    const seen = new Set();
    for (const url of urls) {
      if (!url || seen.has(url) || imageCache.has(url)) continue;
      seen.add(url);
      queue.push(url);
    }
    if (!queue.length) return;
    let next = 0;
    const parallel = Math.max(1, Math.min(Number(concurrency) || 6, queue.length));
    const worker = async () => {
      while (true) {
        if (Number.isFinite(deadline) && Date.now() >= deadline) return;
        const index = next++;
        if (index >= queue.length) return;
        let data = await loadImageData(queue[index], 8000);
        if (!data && !Number.isFinite(deadline)) {
          for (const delayMs of [250, 800, 1800]) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            data = await loadImageData(queue[index], 8000);
            if (data) break;
          }
        }
        if (typeof onProgress === "function") onProgress();
      }
    };
    const workers = [];
    for (let index = 0; index < parallel; index++) workers.push(worker());
    const all = Promise.all(workers).catch(() => {});
    if (!Number.isFinite(deadline)) {
      await all;
      return;
    }
    let timer = null;
    await Promise.race([
      all,
      new Promise((resolve) => {
        timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
      }),
    ]);
    if (timer !== null) clearTimeout(timer);
  }

  function pageUrl(raw, base, fallbackId) {
    let href = "";
    try {
      const url = new URL(String(raw || ""), base);
      if (url.username || url.password || url.href.length > 500) href = "";
      else if (url.protocol === "https:") href = url.href;
      else if (url.protocol === "http:") {
        url.protocol = "https:";
        href = url.href;
      }
    } catch {
      href = "";
    }
    if (href) return href;
    if (!fallbackId) return "";
    return (base || MAIN_BASE).replace(/\/+$/, "") + "/archives/" + encodeURIComponent(fallbackId) + "/";
  }

  function validId(value) {
    return /^[\w.-]{1,80}$/.test(String(value || ""));
  }

  function archiveId(value) {
    const match = /\/archives\/([^/?#]+)\/?/.exec(String(value || ""));
    if (!match) return "";
    try {
      const id = decodeURIComponent(match[1]);
      return validId(id) ? id : "";
    } catch {
      return "";
    }
  }

  function episodeId(articleId, index) {
    return articleId + "_v" + String(index);
  }

  function splitRef(value) {
    const raw = String(value == null ? "" : value);
    const match = /^(.*)_v(\d+)$/.exec(raw);
    const articleId = match ? match[1] : raw;
    const index = match ? Number(match[2]) : 1;
    if (!validId(articleId) || !Number.isSafeInteger(index) || index < 1) {
      throw new Error("内容不存在");
    }
    return { articleId, index };
  }

  function yearOf(date) {
    const year = Number(String(date || "").slice(0, 4));
    return year >= 1888 && year <= 2100 ? year : 0;
  }

  function listPath(filterId, query, page) {
    const target = Math.max(1, Math.floor(Number(page)) || 1);
    const keyword = queryText(query);
    if (keyword) {
      return "/search/" + encodeURIComponent(keyword) + "/" + (target > 1 ? target + "/" : "");
    }
    const filter = filters.get(filterId) || filters.get("home");
    if (!filter || !filter.category) return target > 1 ? "/page/" + target + "/" : "/";
    return "/category/" + encodeURIComponent(filter.category) + "/" +
      (target > 1 ? target + "/" : "");
  }

  function parseList(html) {
    const rows = [];
    const seen = new Set();
    const blocks = html.match(/<article\b[\s\S]*?<\/article>/gi) || [];
    for (const block of blocks) {
      if (!/post-card-title/i.test(block)) continue;
      let path = "";
      for (const tag of openingTags(block, "meta")) {
        if (attr(tag, "itemprop").toLowerCase() === "url mainentityofpage") {
          path = attr(tag, "content");
          break;
        }
      }
      if (!path) {
        const anchor = /href=["']([^"']*\/archives\/[^"']*)["']/i.exec(block);
        if (anchor) path = anchor[1];
      }
      const id = archiveId(path);
      if (!id || seen.has(id)) continue;
      const titleMatch = /<h2[^>]*class=["'][^"']*post-card-title[^"']*["'][^>]*>([\s\S]*?)<\/h2>/i.exec(block) ||
        /<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(block);
      const title = titleMatch ? clean(titleMatch[1], 80) : "";
      if (!title) continue;

      let date = "";
      const timeMatch = /<time\b[^>]*datetime=["']([^"']+)["'][^>]*>/i.exec(block);
      if (timeMatch) date = decodeEntities(timeMatch[1]);
      if (!date) {
        const dateMatch = /<meta\b[^>]*itemprop=["']datePublished["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(block);
        if (dateMatch) date = decodeEntities(dateMatch[1]);
      }

      const posterAttr = attr(block, "x-bg-loader-url") || attr(block, "z-bg-loader-url") ||
        attr(block, "data-bg") || attr(block, "data-original");
      const tagMatch = /<span[^>]*class=["'][^"']*post-card-tag[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block);
      const badgeMatch = /<span[^>]*class=["'][^"']*wraps[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block);
      const subtitle = tagMatch ? clean(tagMatch[1], 24) : "";
      const badge = badgeMatch ? clean(badgeMatch[1], 8) : "";

      seen.add(id);
      rows.push({
        id,
        title,
        poster: imageUrl(posterAttr),
        year: yearOf(date),
        subtitle,
        badge,
        date,
      });
    }
    return rows;
  }

  function parsePager(html, page) {
    let pages = 0;
    let hasMore = false;
    const info = /<span[^>]*class=["'][^"']*\bpage-info\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(html);
    if (info) {
      const numbers = /(\d+)\s*\/\s*(\d+)/.exec(plain(info[1]));
      if (numbers) pages = Math.max(0, Number(numbers[2]) || 0);
    }
    if (pages > 0) {
      hasMore = page < pages;
    } else {
      hasMore = /<li[^>]*class=["'][^"']*\bnext\b[^"']*["'][^>]*>/i.test(html) ||
        /<link[^>]*rel=["']next["'][^>]*>/i.test(html);
    }
    return { pages, hasMore };
  }

  function card(row) {
    const result = {
      id: row.id,
      title: row.title,
      poster: cachedImage(row.poster),
      open: "plugin",
    };
    if (row.year) result.year = row.year;
    if (row.subtitle) result.subtitle = row.subtitle;
    if (row.badge) result.badge = row.badge;
    return result;
  }

  function parsePlayers(html, base) {
    const players = [];
    for (const tag of openingTags(html, "div")) {
      if (!/\bclass\s*=\s*(?:"[^"]*\bdplayer\b[^"]*"|'[^']*\bdplayer\b[^']*')/i.test(tag)) continue;
      const raw = attr(tag, "data-config");
      if (!raw) continue;
      let config;
      try {
        config = JSON.parse(raw);
      } catch {
        continue;
      }
      const h264 = videoUrl(config && config.video && config.video.url, base);
      const h265 = videoUrl(config && config.video_h265 && config.video_h265.url, base);
      players.push({
        h264,
        h265,
        live: !!(config && config.live === true),
        playable: !!(h264 || h265),
      });
    }
    return players;
  }

  function postContent(html) {
    const start = html.indexOf('<div class="post-content" itemprop="articleBody">');
    if (start < 0) return "";
    let end = html.indexOf('<div class="post-actions">', start);
    if (end < 0) end = html.indexOf("<footer", start);
    if (end < 0) end = html.length;
    return html.slice(start, end);
  }

  function parsePhotos(html, base) {
    const content = postContent(html);
    if (!content) return [];
    const photos = [];
    const seen = new Set();
    for (const tag of openingTags(content, "img")) {
      const raw = attr(tag, "z-image-loader-url") || attr(tag, "data-original") ||
        attr(tag, "data-src") || attr(tag, "src");
      const url = imageUrl(raw, base);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const caption = clean(attr(tag, "alt") || attr(tag, "title"), 40);
      photos.push(caption ? { url, caption } : { url });
      if (photos.length >= 24) break;
    }
    return photos;
  }

  function categoriesOf(html, meta) {
    const values = [];
    const seen = new Set();
    const add = (value) => {
      const label = clean(value, 24);
      if (!label || seen.has(label) || values.length >= 8) return;
      seen.add(label);
      values.push(label);
    };
    const postMeta = /<ul[^>]*class=["'][^"']*\bpost-meta\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i.exec(html);
    if (postMeta) {
      const pattern = /href=["'][^"']*\/category\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
      let match;
      while ((match = pattern.exec(postMeta[1])) && values.length < 8) add(match[1]);
    }
    if (!values.length && meta.keywords) {
      for (const keyword of meta.keywords.split(/[,，]/)) {
        if (values.length >= 8) break;
        add(keyword);
      }
    }
    return values;
  }

  function makeDetail(html, base, articleId) {
    const meta = metaValues(html);
    const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    let title = clean(heading ? heading[1] : (meta.headline || meta["og:title"] || ""), 120);
    if (!title) {
      const pageTitle = /<title>([\s\S]*?)<\/title>/i.exec(html);
      if (pageTitle) title = clean(String(pageTitle[1]).split("|")[0], 120);
    }
    if (!title) throw new Error("没有找到这条内容");

    const photos = parsePhotos(html, base);
    const players = parsePlayers(html, base);
    const poster = imageUrl(meta.image, base) || (photos[0] && photos[0].url) || imageUrl(meta["og:image"], base);
    const date = meta["article:published_time"] || meta.datepublished || "";
    const canonical = (() => {
      for (const tag of openingTags(html, "link")) {
        if (/\bcanonical\b/i.test(attr(tag, "rel"))) return attr(tag, "href");
      }
      return "";
    })();
    const author = (() => {
      const before = html.slice(0, html.indexOf('<div class="post-content"') >= 0 ? html.indexOf('<div class="post-content"') : html.length);
      const match = /<a\b[^>]*href=["']\/author\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(before);
      const name = match ? clean(match[1], 80) : "";
      return name ? [{ name, role: "作者" }] : [];
    })();
    const genres = categoriesOf(html, meta);
    const overview = clean(meta.description || meta["og:description"] || "", 2000);
    const playable = players.some((player) => player.playable);
    const result = {
      title,
      overview,
      poster,
      releaseDate: limit(date, 40),
      genres,
      credits: author,
      photos,
      url: pageUrl(canonical, base, articleId),
      playable,
    };
    const year = yearOf(date);
    if (year) result.year = year;
    if (players.length > 1) {
      result.episodes = players.length + "段视频";
      result.episodeList = players.map((player, index) => ({
        id: episodeId(articleId, index + 1),
        title: "视频 " + String(index + 1),
        index: index + 1,
        playable: player.playable,
      }));
    }
    return result;
  }

  function readPlayInfo(html, base, index) {
    const players = parsePlayers(html, base);
    if (!players.length) throw new Error("这条内容没有可播放的视频");
    const player = players[index - 1];
    if (!player) throw new Error("这条内容没有这个视频");
    if (!player.playable) throw new Error("这条视频没有播放地址");
    const info = {
      url: player.h264 || player.h265,
      live: player.live,
    };
    if (player.h264 && player.h265 && player.h264 !== player.h265) {
      info.lines = [
        { id: "h264", label: "H.264" },
        { id: "h265", label: "H.265", url: player.h265 },
      ];
    }
    return info;
  }

  function remember(rows, base) {
    for (const row of rows) {
      entries.set(row.id, { base, title: row.title, poster: row.poster, year: row.year });
      if (entries.size > 500) entries.delete(entries.keys().next().value);
    }
  }

  function entryBaseFor(id) {
    const value = entries.get(id);
    return value && isPageBase(value.base) ? value.base : "";
  }

  async function fetchHtml(base, path, timeout) {
    const ms = Math.max(1000, Math.min(15000, Math.round(Number(timeout) || 8000)));
    return harbor.call("httpGet", { url: base + path, timeoutMs: ms });
  }

  async function resolveEntry(deadline) {
    if (entryBase && Date.now() < entryExpires) return entryBase;
    if (entryPromise) return entryPromise;
    const remaining = deadline - Date.now();
    const timeout = Math.max(1000, Math.min(5000, remaining - 3500));
    entryPromise = (async () => {
      const html = await harbor.call("httpGet", { url: ENTRY_BASE + "/", timeoutMs: timeout });
      let link = "";
      for (const tag of openingTags(html, "a")) {
        if (attr(tag, "data-entry-key").toLowerCase() === "main") {
          link = attr(tag, "href");
          break;
        }
      }
      if (!link) throw new Error("官方入口没有返回可用的主站地址");
      const base = originOf(link);
      if (!isPageBase(base)) throw new Error("官方入口返回了插件未允许的站点地址");
      entryBase = base;
      entryExpires = Date.now() + 5 * 60 * 1000;
      return base;
    })();
    try {
      return await entryPromise;
    } finally {
      entryPromise = null;
    }
  }

  async function sourceBases(deadline) {
    const result = [];
    const add = (base) => {
      if (base && isPageBase(base) && !result.includes(base)) result.push(base);
    };
    if (state.source === "auto") add(autoBase);
    else if (state.source === "main") add(MAIN_BASE);
    else if (state.source === "mirror") add(MIRROR_BASE);
    else if (state.source === "entry") {
      try {
        add(await resolveEntry(deadline));
      } catch {
        // Fall back to the public addresses when the entry page is unavailable.
      }
    }
    add(MAIN_BASE);
    add(MIRROR_BASE);
    return [...new Set(result)];
  }

  async function withSource(operation, preferredBase, budget) {
    const deadline = Date.now() + (budget || 13000);
    let lastError = null;
    let bases = [];
    if (preferredBase && isPageBase(preferredBase)) bases.push(preferredBase);
    try {
      bases.push(...await sourceBases(deadline));
    } catch (error) {
      lastError = error;
    }
    bases = [...new Set(bases.filter((base) => isPageBase(base)))];
    if (!bases.length) throw lastError || new Error("站点暂时无法访问");

    for (const base of bases) {
      const remaining = deadline - Date.now();
      if (remaining < 1200) break;
      const timeout = Math.max(1000, Math.min(8000, Math.floor(remaining - 300)));
      try {
        const result = await operation(base, timeout);
        return { base, result };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("站点暂时无法访问");
  }

  async function fetchList(base, filterId, query, page, timeout) {
    const html = await fetchHtml(base, listPath(filterId, query, page), timeout);
    const rows = parseList(html);
    const pager = parsePager(html, page);
    return {
      rows,
      // The site exposes its page count but not an exact item count.
      total: pager.pages ? pager.pages * PAGE_SIZE : 0,
      hasMore: pager.hasMore,
    };
  }

  function currentGroup() {
    if (state.filter && filterGroups.has(state.filter)) return filterGroups.get(state.filter);
    return groupIds.has(state.group) ? state.group : "featured";
  }

  function publishLibrary(status, error, rows) {
    harbor.setLibrary({
      groups,
      activeFilterId: state.filter,
      activeGroupId: currentGroup(),
      items: rows.map(card),
      status,
      error: error || "",
      sourceSwitcher: {
        options: SOURCES,
        activeId: state.source,
      },
      searchable: true,
      query: state.query,
      views: ["poster", "thumb", "list"],
      page: state.page,
      pageSize: PAGE_SIZE,
      total: state.total,
      hasMore: state.hasMore,
    });
  }

  function errorMessage(error) {
    const message = error && error.message ? clean(error.message, 160) : "";
    return message || "加载失败，请稍后重试";
  }

  function syncFilterState(payload) {
    if (payload.groupId && groupIds.has(payload.groupId)) state.group = payload.groupId;
    if (Array.isArray(payload.ids)) {
      if (payload.ids.length === 0) {
        state.filter = "";
      } else {
        const candidate = String(payload.id && filters.has(payload.id) ? payload.id : payload.ids[0]);
        if (filters.has(candidate)) state.filter = candidate;
      }
    } else if (filters.has(payload.id)) {
      state.filter = payload.id;
    }
    if (state.filter && filterGroups.has(state.filter)) state.group = filterGroups.get(state.filter);
  }

  async function load() {
    const ticket = ++state.ticket;
    await ready;
    if (ticket !== state.ticket) return;
    const deadline = Date.now() + 13000;
    publishLibrary("loading", "", []);
    const snapshot = {
      filter: state.filter,
      query: state.query,
      page: state.page,
    };
    try {
      const pageBudget = Math.max(2000, Math.min(10000, deadline - Date.now() - 2500));
      const { base, result } = await withSource(
        (address, timeout) => fetchList(address, snapshot.filter, snapshot.query, snapshot.page, timeout),
        "",
        pageBudget,
      );
      if (ticket !== state.ticket) return;
      if (state.source === "auto") autoBase = base;
      remember(result.rows, base);
      state.total = result.total;
      state.hasMore = result.hasMore;
      publishLibrary("ready", "", result.rows);
      const pendingPosters = result.rows
        .map((row) => row.poster)
        .filter((url) => url && !imageCache.has(url));
      if (pendingPosters.length) {
        activeImageTicket = ticket;
        let scheduled = false;
        const paint = () => {
          if (scheduled || ticket !== state.ticket) return;
          scheduled = true;
          setTimeout(() => {
            scheduled = false;
            if (ticket === state.ticket) publishLibrary("ready", "", result.rows);
          }, 120);
        };
        void prefetchImages(pendingPosters, Infinity, 4, paint).then(() => {
          if (ticket !== state.ticket) return;
          activeImageTicket = 0;
          publishLibrary("ready", "", result.rows);
          const nextPage = queuedPage;
          queuedPage = 0;
          if (nextPage > state.page) {
            state.page = nextPage;
            void load();
          }
        });
      }
    } catch (error) {
      if (ticket !== state.ticket) return;
      state.total = 0;
      state.hasMore = false;
      publishLibrary("error", errorMessage(error), []);
    }
  }

  async function searchItems(value) {
    await ready;
    const query = queryText(value);
    if (!query) return [];
    const deadline = Date.now() + 13000;
    const pageBudget = Math.max(2000, Math.min(10000, deadline - Date.now() - 2500));
    const { base, result } = await withSource(
      (address, timeout) => fetchList(address, "", query, 1, timeout),
      "",
      pageBudget,
    );
    remember(result.rows, base);
    const rows = result.rows.slice(0, 16);
    await prefetchImages(rows.map((row) => row.poster), deadline - 200, 6);
    return rows.map(card);
  }

  async function refreshHome() {
    const ticket = ++homeTicket;
    await ready;
    try {
      const { base, result } = await withSource(async (address, timeout) => {
        const rows = await Promise.all(HOME_ROWS.map(async (row) => {
          try {
            const html = await fetchHtml(address, listPath(row.filter, "", 1), timeout);
            return { title: row.title, rows: parseList(html) };
          } catch {
            return { title: row.title, rows: [] };
          }
        }));
        if (!rows.some((row) => row.rows.length)) throw new Error("首页没有内容");
        return rows;
      }, "", 14000);
      if (ticket !== homeTicket) return;
      if (state.source === "auto") autoBase = base;
      for (const row of result) remember(row.rows, base);
      const homeRows = result.filter((row) => row.rows.length);
      const paint = () => {
        if (ticket !== homeTicket) return;
        harbor.setHome(homeRows.map((row) => ({
          title: row.title,
          items: row.rows.slice(0, 16).map(card),
        })));
      };
      let scheduled = false;
      const paintSoon = () => {
        if (scheduled || ticket !== homeTicket) return;
        scheduled = true;
        setTimeout(() => {
          scheduled = false;
          paint();
        }, 120);
      };
      paint();
      const posterUrls = homeRows.flatMap((row) => row.rows.slice(0, 16).map((item) => item.poster));
      const pendingPosters = posterUrls.filter((url) => url && !imageCache.has(url));
      if (pendingPosters.length) {
        void prefetchImages(pendingPosters, Infinity, 4, paintSoon).then(paintSoon);
      }
    } catch {
      // Keep the previous home rows when the upstream site fails.
    }
  }

  harbor.handle("getDetail", async ({ id }) => {
    await ready;
    const deadline = Date.now() + 13000;
    const { articleId } = splitRef(id);
    const pageBudget = Math.max(2000, Math.min(10000, deadline - Date.now() - 2500));
    const { base, result: detail } = await withSource(
      async (address, timeout) => {
        const html = await fetchHtml(address, "/archives/" + encodeURIComponent(articleId) + "/", timeout);
        return makeDetail(html, address, articleId);
      },
      entryBaseFor(articleId),
      pageBudget,
    );
    const previous = entries.get(articleId) || {};
    entries.set(articleId, {
      ...previous,
      base,
      title: detail.title,
      poster: detail.poster,
      year: detail.year,
    });
    if (entries.size > 500) entries.delete(entries.keys().next().value);
    const rawPoster = detail.poster;
    const rawPhotos = detail.photos;
    const imageUrls = [];
    if (rawPoster) imageUrls.push(rawPoster);
    for (const photo of rawPhotos) if (photo.url) imageUrls.push(photo.url);
    if (imageUrls.length) await prefetchImages(imageUrls, deadline - 200, 6);
    detail.poster = rawPoster ? cachedImage(rawPoster) : "";
    detail.photos = rawPhotos
      .map((photo) => ({ ...photo, url: cachedImage(photo.url) }))
      .filter((photo) => photo.url);
    return detail;
  });

  harbor.handle("getPlayInfo", async ({ id }) => {
    await ready;
    const { articleId, index } = splitRef(id);
    const { result } = await withSource(
      async (address, timeout) => {
        const html = await fetchHtml(address, "/archives/" + encodeURIComponent(articleId) + "/", timeout);
        return readPlayInfo(html, address, index);
      },
      entryBaseFor(articleId),
      12500,
    );
    return result;
  });

  harbor.handle("search", async ({ query }) => {
    return { items: await searchItems(query) };
  });

  harbor.on("show", (payload) => {
    if (!payload || payload.slot !== "page") return;
    void load();
  });

  harbor.on("filter", (payload) => {
    if (!payload || typeof payload !== "object") return;
    if (payload.reason === "page") {
      const page = Number(payload.page);
      if (Number.isSafeInteger(page) && page >= 1) {
        if (page > state.page && activeImageTicket === state.ticket) {
          queuedPage = page;
          return;
        }
        queuedPage = 0;
        state.page = page;
        void load();
      }
      return;
    }
    if (payload.reason === "sort") return;
    syncFilterState(payload);
    if (typeof payload.query === "string") state.query = queryText(payload.query);
    const page = Number(payload.page);
    queuedPage = 0;
    state.page = Number.isSafeInteger(page) && page >= 1 ? page : 1;
    void load();
  });

  harbor.on("source", async (payload) => {
    await ready;
    const next = payload && payload.id;
    if (!SOURCE_IDS.has(next) || next === state.source) return;
    state.source = next;
    state.page = 1;
    queuedPage = 0;
    autoBase = "";
    void harbor.call("storageSet", { value: { source: state.source } }).catch(() => {});
    void load();
    void refreshHome();
  });

  harbor.on("home", () => {
    void refreshHome();
  });

  harbor.register({
    sidebar: { label: "51吃瓜", icon: "flame" },
    page: { title: "51吃瓜" },
    search: { title: "51吃瓜" },
  });

  const ready = (async () => {
    try {
      const saved = await harbor.call("storageGet");
      if (saved && typeof saved === "object" && SOURCE_IDS.has(saved.source)) {
        state.source = saved.source;
      }
    } catch {
      // Use the default source when saved settings are unavailable.
    }
  })();

  void refreshHome();
})();
