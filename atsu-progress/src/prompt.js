import readline from "readline";

let rl;

export function openPrompts() {
  rl = readline.createInterface({ input: process.stdin, output: process.stdout });
}

export function closePrompts() {
  try {
    rl?.close();
  } catch {}
}

export function ask(question) {
  return new Promise((resolve) => {
    rl.question(question, (ans) => resolve(String(ans ?? "").trim()));
  });
}

export async function askYesNo(question, defaultYes = true) {
  const hint = defaultYes ? "Y/n" : "y/N";
  const a = await ask(`${question} [${hint}]: `);
  if (!a) return defaultYes;
  return /^y/i.test(a);
}

export async function askNumber(question, defaultValue) {
  const a = await ask(
    defaultValue == null ? `${question}: ` : `${question} [${defaultValue}]: `
  );
  if (a === "" && defaultValue != null) return defaultValue;
  const n = Number(a);
  if (!Number.isFinite(n)) throw new Error(`Expected a number, got: ${a}`);
  return n;
}

export async function pickFromList(title, items, labelFn) {
  console.log(title);
  items.forEach((item, i) => console.log(`  [${i + 1}] ${labelFn(item)}`));
  console.log("  [0] cancel / other");
  const n = Number(await ask("Choice: "));
  if (!n) return null;
  if (n < 1 || n > items.length) throw new Error("Invalid choice");
  return items[n - 1];
}
