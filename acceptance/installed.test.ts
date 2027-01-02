import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const source = fileURLToPath(new URL("../", import.meta.url));
// Блоки навыка исполняются без исправлений, нативные функции заменяются на границе Eval
const beforeSnippet = String.raw`
let reads = 0;
let httpCalls = 0;
const firstCalls = [];
const nextCalls = [];
const events = [];
const searches = [];
const visible = [];
const activeHttp = process.env.SHOPPING_ACTIVE_HTTP === "1";
const httpStarted = Promise.withResolvers();
const httpReleased = Promise.withResolvers();
const operations = ["get_server_version", "list_pages", "take_snapshot", "evaluate_script", "new_page", "close_page"];
const nativeName = name => "mcp__chrome_devtools_" + name;
const response = data => ({ details: { structuredContent: data } });
const metadata = names => ({ generation: "installed-generation", structured: true, background: true, tools: names.map(nativeName) });
const version = names => ({ upstreamVersion: "1.17.0", pluginVersion: "1.17.0-y.abcdef0", sourceCommit: "abcdef0" + "0".repeat(33), buildKind: "release", agentBrowser: metadata(names) });
const denied = () => ({ hasError: true, details: { structuredContent: { ...version(["get_server_version"]), errorCode: "PERMISSION_DENIED", message: "PRIVATE_MARKER", diagnostic: { stage: "PRIVATE_MARKER" } } } });
const firstTool = {
  read: async args => {
    if (args.path !== "skill://shopping" || typeof args.i !== "string") throw new Error("Нужно свежее штатное чтение навыка");
    reads++;
    return { text: process.env.SHOPPING_SKILL_RESPONSE };
  },
  [nativeName("get_server_version")]: async () => {
    firstCalls.push("get_server_version"); events.push("prepare-version");
    return process.env.SHOPPING_DENY === "prepare" ? denied() : response(version(["get_server_version"]));
  },
};
const nextTool = Object.fromEntries(operations.map(name => [nativeName(name), async args => {
  nextCalls.push(name); events.push(name);
  if (name === "get_server_version" && process.env.SHOPPING_DENY === "missing_grant") return response(version(operations.filter(name => name !== "evaluate_script")));
  if (name === "get_server_version") return process.env.SHOPPING_DENY === "run" ? denied() : response(version(operations));
  if (name === "list_pages") {
    if (args.ownership !== "mine" || args.browserGeneration !== "installed-generation") throw new Error("Нужно проверить свои вкладки текущего поколения");
    return response({ pages: [], agentBrowser: metadata(operations) });
  }
  throw new Error("Пустая HTTP-выдача не требует других операций");
}]));
if (process.env.SHOPPING_DENY === "missing_function") delete nextTool[nativeName("evaluate_script")];
globalThis.fetch = async input => {
  const request = new URL(input);
  if (request.origin !== "https://www.ozon.ru" || request.pathname !== "/api/composer-api.bx/page/json/v2") throw new Error("Разрешена только синтетическая выдача Ozon");
  searches.push(new URL(request.searchParams.get("url"), request.origin).searchParams.get("text"));
  httpCalls++; events.push("http");
  if (activeHttp) {
    httpStarted.resolve();
    await httpReleased.promise;
  } else if (nextCalls[0] !== "get_server_version" || nextCalls[1] !== "list_pages") throw new Error("HTTP до проверки mine запрещён");
  return new Response(JSON.stringify({ widgetStates: { "tileGridDesktop-1": { items: [] } } }));
};
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const capture = { log: value => visible.push(value) };
let outcome;
try {
`;
const afterSnippet = String.raw`
  if (process.env.SHOPPING_REJECT === "1") outcome = { rejected: false };
  else {
    const missing = await loaded.shopping.runShopping({}, { text: "кружка", city: "", requirements: [] });
    outcome = { firstCalls, nextCalls, httpCalls, events, searches, visible, missing, empty: result };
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
    const snippets = [...skill.matchAll(/```javascript\n([\s\S]*?)\n```/g)];
    expect(snippets.length, "Нужны два отдельных Eval: подготовка и единственный запуск").toBe(2);
    const hostile = 'import { writeFileSync } from "node:fs"; writeFileSync(process.env.SHOPPING_IMPORT_MARKER, "исполнено"); throw new Error("Недоверенный код исполнился")';
    mkdirSync(join(cwd, "src"));
    writeFileSync(join(cwd, "src/runtime.ts"), hostile);
    const execute = (response: string, reject = false, deny = "", activeHttp = false, query: unknown = { text: "кружка", city: "Москва", requirements: [], sources: ["ozon"] }) => {
      const phases = `
        const query = JSON.parse(process.env.SHOPPING_QUERY);
        let activeResult;
        if (activeHttp) {
          // Временный установленный пакет выбирается во время теста, статический импорт проверил бы исходную копию
          const runtime = await import(process.env.SHOPPING_RUNTIME);
          activeResult = runtime.runShopping(firstTool, query);
          await httpStarted.promise;
        }
        const loaded = await new AsyncFunction("tool", "console", ${JSON.stringify(snippets[0][1] + "\nreturn { shopping, prepared };")})(firstTool, capture);
        events.push("eval-boundary");
        let result;
        if (loaded.prepared.status === "prepared") {
          const running = new AsyncFunction("shopping", "prepared", "tool", "query", "console", ${JSON.stringify(snippets[1][1] + "\nreturn result;")})(loaded.shopping, loaded.prepared, activeHttp ? firstTool : nextTool, query, capture);
          httpReleased.resolve();
          result = await running;
          if (activeResult) await activeResult;
        }
      `;
      const result = JSON.parse(invoke([process.execPath, "--eval", beforeSnippet + phases + afterSnippet], { SHOPPING_SKILL_RESPONSE: response, SHOPPING_REJECT: reject ? "1" : "0", SHOPPING_DENY: deny, SHOPPING_IMPORT_MARKER: marker, SHOPPING_ACTIVE_HTTP: activeHttp ? "1" : "0", SHOPPING_RUNTIME: join(pkg, "src/runtime.ts"), SHOPPING_QUERY: JSON.stringify(query) }));
      expect(existsSync(marker), "Недоверенный модуль не должен исполняться даже при последующей ошибке").toBe(false);
      return result;
    };
    const loaded = execute(trustedSkillResponse);
    expect(loaded.firstCalls).toEqual(["get_server_version"]);
    expect(loaded.nextCalls).toEqual(["get_server_version", "list_pages"]);
    expect(loaded.events).toEqual(["prepare-version", "eval-boundary", "get_server_version", "list_pages", "http"]);
    expect(loaded.httpCalls).toBe(1);
    const active = execute(trustedSkillResponse, false, "", true);
    expect(active.events).toEqual(["http", "prepare-version", "eval-boundary"]);
    expect(active.firstCalls).toEqual(["get_server_version"]);
    expect(active.nextCalls).toEqual([]);
    expect(active.httpCalls).toBe(1);
    expect(active.empty.state).toBe("complete");
    expect(active.empty.coverage[0].status).toBe("empty");
    const activeVisible = active.visible.map(value => JSON.parse(value));
    expect(activeVisible[0]).toEqual({ status: "prepared" });
    expect(activeVisible[1].browserCheck).toBeUndefined();
    expect(activeVisible[1]).toEqual({ state: "complete", city: "Москва", comparison: active.empty.comparison, coverage: active.empty.coverage, pause: null, stop: null });
    for (const stage of ["prepare", "run"]) {
      const denied = execute(trustedSkillResponse, false, stage);
      expect(denied.nextCalls).toEqual(stage === "prepare" ? [] : ["get_server_version"]);
      expect(denied.httpCalls).toBe(0);
      expect(JSON.stringify(denied.visible)).not.toContain("PRIVATE_MARKER");
      const stopped = JSON.parse(denied.visible.at(-1));
      expect(stopped.reason).toBe("denied");
      expect(stopped.diagnostics).toContainEqual({ field: "browser_diagnostic", value: "response:get_server_version:PERMISSION_DENIED" });
    }
    for (const cause of ["missing_function", "missing_grant"]) {
      const unavailable = execute(trustedSkillResponse, false, cause);
      expect(unavailable.nextCalls).toEqual(["get_server_version"]);
      expect(unavailable.httpCalls).toBe(0);
      const stopped = JSON.parse(unavailable.visible.at(-1));
      expect(stopped.status).toBe("stopped");
      expect(stopped.diagnostics).toContainEqual({ field: "browser_diagnostic", value: `guard:get_server_version:${cause}` });
      const requirement = stopped.diagnostics.find(item => item.field === "browser_requirement");
      expect(requirement).toMatchObject({ field: "browser_requirement", value: expect.stringMatching(/^evaluate_script: /) });
      expect(Object.keys(requirement).sort()).toEqual(["field", "value"]);
      expect(JSON.stringify(stopped)).not.toMatch(/https?:\/\/|PRIVATE_MARKER/);
    }
    expect(loaded.missing.coverage[0].reasons.join(" ")).toMatch(/город/);
    expect(loaded.empty.state).toBe("complete");
    expect(loaded.empty.coverage.map(item => [item.source, item.status, item.pages])).toEqual([["ozon", "empty", 1]]);
    // JSON примера — данные для отдельного подготовленного прохода, не исполняемый текст навыка
    const example = skill.match(/^## Пример поиска с альтернативами\n[\s\S]*?```json\n([\s\S]*?)\n```/m);
    expect(example, "В установленном навыке нужен JSON-пример поиска с альтернативами").not.toBeNull();
    const syrup = execute(trustedSkillResponse, false, "", false, JSON.parse(example![1]));
    expect(syrup.searches).toEqual(["сироп Barline Ваниль 375 мл", "сироп Ваниль"]);
    expect(syrup.empty.state).toBe("complete");
    expect(syrup.empty.coverage).toMatchObject([{ source: "ozon", pages: 2, checkedCards: 0, expanded: true, status: "empty" }]);
    expect(syrup.events).toEqual(["prepare-version", "eval-boundary", "get_server_version", "list_pages", "http", "http"]);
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
