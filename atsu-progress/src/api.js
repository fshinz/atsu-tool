import { getCookieHeader } from "./auth.js";

export const BASE = "https://atsu.moe";

function baseHeaders() {
  const cookie = getCookieHeader();
  if (!cookie) throw new Error("Not authenticated");
  return {
    accept: "application/json, */*",
    "content-type": "application/json",
    origin: BASE,
    referer: `${BASE}/`,
    "user-agent": "atsu-progress/1.1 (+local CLI)",
    cookie,
  };
}

export async function api(pathname, { method = "GET", body, headers } = {}) {
  const url = pathname.startsWith("http") ? pathname : `${BASE}${pathname}`;
  const init = {
    method,
    headers: { ...baseHeaders(), ...headers },
  };
  if (body != null) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} ${method} ${pathname}: ${text.slice(0, 400)}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Auto: who am I? */
export async function fetchMe() {
  const tries = ["/api/auth/me", "/api/user/me", "/api/me", "/api/user"];
  for (const p of tries) {
    try {
      const data = await api(p);
      const me = data.me || data.user || data;
      if (me && (me.id || me.usernameDisplay || me.username)) return { path: p, me };
    } catch {
      /* next */
    }
  }
  return null;
}

/** Auto: search titles */
export async function searchManga(query) {
  const q = encodeURIComponent(query);
  const tries = [
    `/api/manga/search?q=${q}`,
    `/api/search?q=${q}`,
    `/api/manga/search?query=${q}`,
    `/api/search/manga?q=${q}`,
    `/api/manga?search=${q}`,
  ];
  for (const p of tries) {
    try {
      const data = await api(p);
      const arr =
        data.results ||
        data.mangas ||
        data.items ||
        data.data ||
        (Array.isArray(data) ? data : null);
      if (Array.isArray(arr) && arr.length) {
        return arr.map((item) => ({
          id: item.id || item.mangaId || item.slug,
          title: item.title || item.name || "?",
          type: item.type || item.mediaType || "",
          medium: item.medium || "",
          raw: item,
        })).filter((x) => x.id);
      }
    } catch {
      /* next */
    }
  }
  return [];
}

/** Auto: full chapter list */
export async function fetchAllChapters(mangaId) {
  return api(`/api/manga/allChapters?mangaId=${encodeURIComponent(mangaId)}`);
}

/** Auto: one chapter (pages + scan id) */
export async function fetchChapter(mangaId, chapterId) {
  const q = `mangaId=${encodeURIComponent(mangaId)}&chapterId=${encodeURIComponent(chapterId)}`;
  const tries = [`/api/read/chapter?${q}`, `/api/chapter?${q}`];
  for (const p of tries) {
    try {
      const data = await api(p);
      return data.readChapter || data.chapter || data;
    } catch {
      /* next */
    }
  }
  return null;
}

/** Auto: manga page/info if available */
export async function fetchMangaPage(mangaId) {
  const tries = [
    `/api/manga/page?id=${encodeURIComponent(mangaId)}`,
    `/api/manga/${encodeURIComponent(mangaId)}`,
    `/api/manga/info?id=${encodeURIComponent(mangaId)}`,
  ];
  for (const p of tries) {
    try {
      return await api(p);
    } catch {
      /* next */
    }
  }
  return null;
}

/**
 * Normalize chapters + auto stats:
 * - sort by number
 * - dedupe by chapter number
 * - tally scan ids
 * - progress fields when present
 */
export function analyzeChapters(listPayload) {
  const raw = listPayload.chapters || listPayload || [];
  if (!Array.isArray(raw)) {
    return { chapters: [], scanTally: new Map(), min: null, max: null };
  }

  let chapters = raw
    .map((c) => ({
      id: c.id || c.chapterId,
      number: Number(c.number ?? c.chapterNumber ?? NaN),
      title: c.title || "",
      pageCount: c.pageCount ?? c.pages ?? null,
      scanId: c.scanId || c.scanlationMangaId || c.mangaScanlationId || null,
      progress: c.progress ?? c.readProgress ?? null,
    }))
    .filter((c) => c.id);

  chapters.sort((a, b) => (a.number || 0) - (b.number || 0));

  const scanTally = new Map();
  for (const c of chapters) {
    if (!c.scanId) continue;
    scanTally.set(c.scanId, (scanTally.get(c.scanId) || 0) + 1);
  }

  // preferred scan = most chapters
  let preferredScan = null;
  let best = 0;
  for (const [id, n] of scanTally) {
    if (n > best) {
      best = n;
      preferredScan = id;
    }
  }

  const nums = chapters.map((c) => c.number).filter(Number.isFinite);

  return {
    chapters,
    scanTally,
    preferredScan,
    min: nums.length ? Math.min(...nums) : null,
    max: nums.length ? Math.max(...nums) : null,
    total: chapters.length,
  };
}

export function filterChapters(chapters, { scanId, after = 0, onlyUnread = true } = {}) {
  let list = chapters.slice();
  if (scanId) {
    const f = list.filter((c) => c.scanId === scanId || !c.scanId);
    if (f.some((c) => c.scanId === scanId)) {
      list = list.filter((c) => !c.scanId || c.scanId === scanId);
    }
  } else {
    // dedupe by number
    const seen = new Set();
    list = list.filter((c) => {
      const k = Number.isFinite(c.number) ? `n:${c.number}` : `id:${c.id}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  return list.filter((c) => {
    if (Number.isFinite(c.number) && c.number <= after) return false;
    if (onlyUnread && c.progress != null && Number(c.progress) >= 1) return false;
    return true;
  });
}

/** Auto-fill pageCount + scanId for a batch */
export async function enrichChapters(mangaId, chapters, { defaultScan, delayMs = 120 } = {}) {
  const out = [];
  for (const c of chapters) {
    let pageCount = c.pageCount;
    let scanId = c.scanId || defaultScan;

    if (pageCount == null || !scanId) {
      const ch = await fetchChapter(mangaId, c.id);
      if (ch) {
        pageCount =
          pageCount ??
          ch.pages?.length ??
          ch.pageCount ??
          (Array.isArray(ch.pages) ? ch.pages.length : null) ??
          1;
        scanId = scanId || ch.scanlationMangaId || ch.scanId || ch.mangaScanlationId;
      } else {
        pageCount = pageCount ?? 1;
      }
      await sleep(delayMs);
    }

    if (!scanId) {
      console.warn(`  skip ${c.id} — no mangaScanlationId`);
      continue;
    }

    out.push({
      ...c,
      pageCount: Math.max(1, Number(pageCount) || 1),
      scanId,
    });
  }
  return out;
}
