import { api } from "./api.js";

/** Build payload matching live atsu.moe syncProgress */
export function buildProgressPayload(mangaId, detailed, { strip = true } = {}) {
  const day = new Date().toISOString().slice(0, 10);
  const ts0 = Date.now();

  const progress = detailed.map((c, i) => ({
    mangaScanlationId: c.scanId,
    mangaId,
    chapterId: c.id,
    page: c.pageCount - 1,
    pages: c.pageCount,
    frac: 1,
    strip,
    day,
    nextChapterId: detailed[i + 1]?.id ?? null,
    readMs: 45_000 + i * 1_000,
    ts: ts0 + i,
  }));

  return { progress };
}

export async function syncProgress(payload) {
  return api("/api/read/syncProgress", {
    method: "POST",
    body: payload,
  });
}
