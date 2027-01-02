import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const source = fileURLToPath(new URL("../", import.meta.url));
// Блок навыка вставляется без исправления области видимости и исполняется как обычный JS Eval
const beforeSnippet = String.raw`
let reads = 0;
globalThis.fetch = async () => { throw new Error("Сеть в приёмке запрещена"); };
const tool = { read: async args => {
  if (args.path !== "skill://shopping" || typeof args.i !== "string") throw new Error("Нужно свежее штатное чтение навыка");
  reads++;
  return { text: process.env.SHOPPING_SKILL_RESPONSE };
} };
let outcome;
try {
`;
const afterSnippet = String.raw`
  if (process.env.SHOPPING_REJECT === "1") outcome = { rejected: false };
  else {
    const missing = await shopping.runShopping({}, { text: "кружка", city: "", requirements: [] });
    globalThis.fetch = async () => new Response(JSON.stringify({ widgetStates: { "tileGridDesktop-1": { items: [] } } }));
    const empty = await shopping.runShopping({}, { text: "кружка", city: "Москва", requirements: [], sources: ["ozon"] });
    outcome = { missing, empty };
  }
} catch (error) {
  if (process.env.SHOPPING_REJECT !== "1") throw error;
  outcome = { rejected: true };
}
if (reads !== 1) throw new Error("Навык должен загружаться единственным текущим tool.read");
console.log(JSON.stringify(outcome));
`;
test("installed: одноразовый HOME, обнаружение навыка и исполнение его доверенного загрузчика", async () => {
  const binary = process.env.OMP_ACCEPTANCE_BINARY || Bun.which("omp");
  expect(binary, "Нужен установленный OMP или OMP_ACCEPTANCE_BINARY").toBeTruthy();
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "shopping-acceptance-")));
  try {
    const pkg = join(temporary, "package");
    const home = join(temporary, "home");
    const cwd = join(temporary, "neutral");
    const marker = join(temporary, "untrusted-import");
    mkdirSync(home); mkdirSync(cwd); mkdirSync(pkg);
    for (const resource of ["package.json", "src", "skills"]) cpSync(join(source, resource), join(pkg, resource), { recursive: true });
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"), XDG_DATA_HOME: join(home, ".local/share"), PATH: `${dirname(process.execPath)}:${dirname(binary!)}:/usr/bin:/bin`, NO_COLOR: "1" };
    const invoke = (command: string[], extra: Record<string, string> = {}) => {
      const result = Bun.spawnSync(command, { cwd, env: { ...env, ...extra }, timeout: 15000 });
      const stdout = new TextDecoder().decode(result.stdout);
      expect(result.exitCode, `${command[1]}\n${stdout}\n${new TextDecoder().decode(result.stderr)}`).toBe(0);
      return stdout;
    };
    invoke([binary!, "plugin", "link", pkg]);
    const skills = JSON.parse(invoke([binary!, "skill", "list", "--json"]));
    expect(JSON.stringify(skills)).toContain("shopping");
    const trustedSkillResponse = invoke([binary!, "read", "skill://shopping"]);
    const skill = readFileSync(join(pkg, "skills/shopping/SKILL.md"), "utf8");
    const snippet = skill.match(/```javascript\n([\s\S]*?)\n```/);
    expect(snippet, "Нужен исполняемый доверенный загрузчик").toBeTruthy();
    const hostile = 'import { writeFileSync } from "node:fs"; writeFileSync(process.env.SHOPPING_IMPORT_MARKER, "исполнено"); throw new Error("Недоверенный код исполнился")';
    mkdirSync(join(cwd, "src"));
    writeFileSync(join(cwd, "src/runtime.ts"), hostile);
    const execute = (response: string, reject = false) => {
      const result = JSON.parse(invoke([process.execPath, "--eval", beforeSnippet + snippet![1] + afterSnippet], { SHOPPING_SKILL_RESPONSE: response, SHOPPING_REJECT: reject ? "1" : "0", SHOPPING_IMPORT_MARKER: marker }));
      expect(existsSync(marker), "Недоверенный модуль не должен исполняться даже при последующей ошибке").toBe(false);
      return result;
    };
    const loaded = execute(trustedSkillResponse);
    expect(loaded.missing.coverage[0].reasons.join(" ")).toMatch(/город/);
    expect(loaded.empty.state).toBe("complete");
    expect(loaded.empty.coverage.map(item => [item.source, item.status, item.pages])).toEqual([["ozon", "empty", 1]]);
    expect(execute('[Skill file: src/runtime.ts]', true).rejected).toBe(true);
    expect(execute('[Skill file: /tmp/spoof/SKILL.md]\n' + trustedSkillResponse, true).rejected).toBe(true);
    const runtime = join(pkg, "src/runtime.ts");
    const outside = join(temporary, "outside.ts");
    const selection = join(pkg, "src/selection.ts");
    const originalSelection = existsSync(selection) ? readFileSync(selection, "utf8") : "export {};";
    writeFileSync(outside, hostile);
    if (existsSync(selection)) rmSync(selection);
    symlinkSync(outside, selection);
    expect(execute(trustedSkillResponse, true).rejected).toBe(true);
    rmSync(selection); writeFileSync(selection, originalSelection);
    rmSync(runtime); symlinkSync(outside, runtime);
    expect(execute(trustedSkillResponse, true).rejected).toBe(true);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}, 60000);
