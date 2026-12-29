#!/usr/bin/env node
import {
  loadEnv,
  saveEnv,
  hasAuth,
  getCookieHeader,
  ENV_PATH,
} from "./auth.js";
import {
  fetchMe,
  searchManga,
  fetchAllChapters,
  fetchMangaPage,
  analyzeChapters,
  filterChapters,
  enrichChapters,
} from "./api.js";
import { buildProgressPayload, syncProgress } from "./progress.js";
import {
  openPrompts,
  closePrompts,
  ask,
  askYesNo,
  askNumber,
  pickFromList,
} from "./prompts.js";

const TYPES = [
  { key: "Manhwa", label: "Manhwa" },
  { key: "Manga", label: "Manga" },
  { key: "Manhua", label: "Manhua" },
  { key: "Novel", label: "Novel" },
  { key: null, label: "Any / skip filter" },
  { key: "__ID__", label: "I already have the manga id" },
];

async function setupAuth() {
  loadEnv();
  if (hasAuth()) {
    const use = await askYesNo(`Use saved auth (${ENV_PATH})?`, true);
    if (use) {
      const me = await fetchMe();
      if (me?.me) {
        const u = me.me.usernameDisplay || me.me.username || me.me.id;
        console.log(`  Logged in as: ${u}`);
        return;
      }
      console.log("  Saved cookies loaded (profile endpoint not found — ok).");
      return;
    }
  }

  console.log(`
Auth
----
Browser → https://atsu.moe (logged in)
F12 → Application → Cookies → copy:
  • token
  • atsumaru-token
`);

  const mode = await ask("Enter [1] two tokens  or  [2] full Cookie string [1]: ");
  if (mode === "2") {
    const cookie = await ask("Cookie: ");
    saveEnv({ ATSU_COOKIE: cookie, ATSU_TOKEN: "", ATSUMARU_TOKEN: "" });
  } else {
    const token = await ask("token = ");
    const atsumaru = await ask("atsumaru-token = ");
    saveEnv({
      ATSU_TOKEN: token,
      ATSUMARU_TOKEN: atsumaru,
      ATSU_COOKIE: "",
    });
  }

  if (!getCookieHeader()) throw new Error("Auth empty");

  const me = await fetchMe();
  if (me?.me) {
    console.log(
      `  OK — ${me.me.usernameDisplay || me.me.username || me.me.id}`
    );
  } else {
    console.log("  Tokens saved. (Could not auto-load profile; continuing.)");
  }
}

function filterByType(results, typeKey) {
  if (!typeKey) return results;
  const t = typeKey.toLowerCase();
  const hit = results.filter(
    (r) =>
      String(r.type).toLowerCase() === t ||
      String(r.medium).toLowerCase().includes(t)
  );
  return hit.length ? hit : results;
}

async function resolveManga(typeKey) {
  if (typeKey === "__ID__") {
    const id = await ask("Manga id (from URL /manga/ID or /read/ID/...): ");
    if (!id) throw new Error("No id");
    const info = await fetchMangaPage(id);
    const title =
      info?.title || info?.data?.title || info?.manga?.title || id;
    const type = info?.type || info?.data?.type || "";
    return { id, title, type };
  }

  for (;;) {
    const q = await ask("Search title (or paste manga id): ");
    if (!q) continue;

    if (/^[a-zA-Z0-9_-]{4,16}$/.test(q) && !/\s/.test(q)) {
      if (await askYesNo(`Treat "${q}" as manga id?`, true)) {
        const info = await fetchMangaPage(q);
        return {
          id: q,
          title: info?.title || info?.data?.title || q,
          type: info?.type || info?.data?.type || typeKey || "",
        };
      }
    }

    process.stdout.write("  Searching… ");
    let results = await searchManga(q);
    console.log(results.length ? `${results.length} hits` : "no API hits");

    if (!results.length) {
      console.log("  Open the series in browser and paste id from the URL.");
      const id = await ask("Manga id: ");
      if (id) {
        const info = await fetchMangaPage(id);
        return {
          id,
          title: info?.title || info?.data?.title || id,
          type: info?.type || typeKey || "",
        };
      }
      continue;
    }

    results = filterByType(results, typeKey).slice(0, 15);
    const picked = await pickFromList(
      "Results:",
      results,
      (r) => `${r.title}  (${r.type || r.medium || "?"})  id=${r.id}`
    );
    if (picked) return picked;
  }
}

async function main() {
  openPrompts();
  console.log("\n╔══════════════════════════════╗");
  console.log("║   atsu-progress (interactive)║");
  console.log("╚══════════════════════════════╝\n");

  try {
    await setupAuth();

    console.log("\nMedia type:");
    TYPES.forEach((t, i) => console.log(`  [${i + 1}] ${t.label}`));
    const ti = Number(await ask("Choice [1-6]: "));
    const typeChoice = TYPES[(ti || 1) - 1] || TYPES[0];

    const manga = await resolveManga(typeChoice.key);
    console.log(`\n→ ${manga.title}  [${manga.id}]  ${manga.type || ""}\n`);

    process.stdout.write("Auto-loading chapters… ");
    const rawList = await fetchAllChapters(manga.id);
    let analyzed = analyzeChapters(rawList);
    console.log(`${analyzed.total} raw\n`);

    if (!analyzed.total) throw new Error("No chapters returned for this id");

    console.log(
      `  Range: ch ${analyzed.min ?? "?"} → ${analyzed.max ?? "?"}`
    );
    console.log(
      `  First: #${analyzed.chapters[0].number} ${analyzed.chapters[0].title}`
    );
    console.log(
      `  Last:  #${analyzed.chapters.at(-1).number} ${analyzed.chapters.at(-1).title}`
    );

    // auto scan
    let scanId = analyzed.preferredScan;
    if (analyzed.scanTally.size > 1) {
      console.log("\nMultiple scanlation groups (auto-picked largest):");
      const scans = [...analyzed.scanTally.entries()].sort((a, b) => b[1] - a[1]);
      scans.forEach(([id, n], i) =>
        console.log(`  [${i + 1}] ${id}  (${n} chapters)${i === 0 ? "  ← default" : ""}`)
      );
      const change = await ask("Pick scan # or Enter for default: ");
      if (change) {
        const idx = Number(change) - 1;
        if (scans[idx]) scanId = scans[idx][0];
      }
    } else if (scanId) {
      console.log(`\n  Auto scan id: ${scanId}`);
    }

    // auto suggest "after" from highest fully-read if progress exists
    let suggestedAfter = 0;
    const withProg = analyzed.chapters.filter(
      (c) => c.progress != null && Number(c.progress) >= 1 && Number.isFinite(c.number)
    );
    if (withProg.length) {
      suggestedAfter = Math.max(...withProg.map((c) => c.number));
      console.log(`\n  Auto: you look finished up to ch ~${suggestedAfter}`);
    }

    const after = await askNumber(
      "Start AFTER chapter number (0 = beginning)",
      suggestedAfter
    );
    const count = await askNumber("How many chapters to mark finished", 10);
    const onlyUnread = await askYesNo("Skip chapters that already look finished?", true);
    const strip = await askYesNo("Vertical strip mode (manhwa-style)?", true);

    let candidates = filterChapters(analyzed.chapters, {
      scanId,
      after,
      onlyUnread,
    });

    // if filtering by scan removed too much, relax missing scan ids
    if (!candidates.length && scanId) {
      candidates = filterChapters(analyzed.chapters, {
        scanId: null,
        after,
        onlyUnread,
      });
    }

    if (!candidates.length) {
      throw new Error("No chapters match filters — try lower --after or include read");
    }

    const pick = candidates.slice(0, count);
    console.log(`\nAuto-selected ${pick.length} chapter(s):`);
    console.table(
      pick.map((c) => ({
        num: c.number,
        id: c.id,
        title: (c.title || "").slice(0, 36),
        pages: c.pageCount ?? "(auto)",
        scan: (c.scanId || scanId || "").slice(0, 12),
      }))
    );

    const mode = (await ask("Proceed? [Y]es / [d]ry-run / [n]o [Y]: ")) || "y";
    if (/^n/i.test(mode)) {
      console.log("Cancelled.");
      return;
    }

    process.stdout.write("\nAuto-filling page counts / scan ids… ");
    const detailed = await enrichChapters(manga.id, pick, {
      defaultScan: scanId,
    });
    console.log(`ok (${detailed.length})\n`);

    if (!detailed.length) throw new Error("Nothing to sync after enrich");

    const payload = buildProgressPayload(manga.id, detailed, { strip });

    console.table(
      payload.progress.map((p, i) => ({
        num: detailed[i].number,
        chapterId: p.chapterId,
        pages: p.pages,
        page: p.page,
        frac: p.frac,
        next: p.nextChapterId,
      }))
    );

    if (/^d/i.test(mode)) {
      console.log("\nDry-run payload:");
      console.log(JSON.stringify(payload, null, 2));
      return;
    }

    const ok = await ask("Type YES to POST syncProgress: ");
    if (ok !== "YES") {
      console.log("Cancelled.");
      return;
    }

    const res = await syncProgress(payload);
    console.log("\nResult:", res);
    console.log("Done. Hard-refresh atsu.moe to see progress.\n");
  } finally {
    closePrompts();
  }
}

main().catch((e) => {
  console.error("\nError:", e.message || e);
  closePrompts();
  process.exit(1);
});
