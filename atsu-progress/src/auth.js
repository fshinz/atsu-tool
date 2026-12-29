
---

### `src/auth.js`

```js
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ENV_PATH = path.join(ROOT, ".env");

export function loadEnv() {
  if (!fs.existsSync(ENV_PATH)) return {};
  const out = {};
  for (const line of fs.readFileSync(ENV_PATH, "utf8").split("\n")) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const i = s.indexOf("=");
    if (i < 0) continue;
    const k = s.slice(0, i).trim();
    let v = s.slice(i + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    out[k] = v;
    if (process.env[k] == null || process.env[k] === "") process.env[k] = v;
  }
  return out;
}

export function saveEnv(partial) {
  const cur = loadEnv();
  const next = { ...cur, ...partial };
  const lines = [
    "# atsu-progress — do not commit",
    `# updated ${new Date().toISOString()}`,
  ];
  for (const [k, v] of Object.entries(next)) {
    if (v == null || String(v) === "") continue;
    lines.push(`${k}=${v}`);
  }
  fs.writeFileSync(ENV_PATH, lines.join("\n") + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(ENV_PATH, 0o600);
  } catch {}
  for (const [k, v] of Object.entries(next)) {
    if (v) process.env[k] = v;
  }
  return ENV_PATH;
}

export function getCookieHeader() {
  loadEnv();
  if (process.env.ATSU_COOKIE?.trim()) return process.env.ATSU_COOKIE.trim();
  const t = process.env.ATSU_TOKEN?.trim();
  const a = process.env.ATSUMARU_TOKEN?.trim();
  if (!t && !a) return null;
  return [t && `token=${t}`, a && `atsumaru-token=${a}`].filter(Boolean).join("; ");
}

export function hasAuth() {
  return Boolean(getCookieHeader());
}

export { ENV_PATH, ROOT };
