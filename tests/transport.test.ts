import { afterEach, expect, test } from "bun:test";
import type { Listing, PageIdentity, PageRead, PublicRead, Tool } from "../src/types.ts";
import { checkBrowser, readPage as readPreparedPage } from "../src/browser.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
async function http() {
  expect(await Bun.file(new URL("../src/http.ts", import.meta.url)).exists(), "Нужен модуль анонимного чтения").toBe(true);
  return import("../src/http.ts");
}
const request: PublicRead = { source: "ozon", operation: "card", url: "https://www.ozon.ru/product/cable-123/" };
function respond(response: () => Response | Promise<Response>) {
  let calls = 0;
  globalThis.fetch = (async (_url, options) => {
    calls++;
    expect(options?.method).toBe("GET");
    expect(options?.credentials).toBe("omit");
    expect(options?.redirect).toBe("manual");
    expect(options?.headers).toBeUndefined();
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    return response();
  }) as typeof fetch;
  return () => calls;
}

test("foreignRedirect: редирект не читается и не повторяется", async () => {
  const { readPublic } = await http();
  const calls = respond(() => new Response(null, { status: 302, headers: { location: "https://example.org/secret" } }));
  expect(await readPublic(request)).toEqual({ status: "blocked", reason: "redirect" });
  expect(calls()).toBe(1);
});

test("tooLarge: фактическое тело ограничено даже без Content-Length", async () => {
  const { readPublic } = await http();
  let cancelled = false;
  respond(() => new Response(new ReadableStream({
    start(controller) { for (let n = 0; n < 9; n++) controller.enqueue(new Uint8Array(1024 * 1024)); },
    cancel() { cancelled = true; },
  })));
  expect(await readPublic(request)).toEqual({ status: "blocked", reason: "too_large" });
  expect(cancelled).toBe(true);
});

test("429: не повторяет заблокированный запрос", async () => {
  const { readPublic } = await http();
  const calls = respond(() => new Response("закрыто", { status: 429 }));
  expect(await readPublic(request)).toEqual({ status: "blocked", reason: "http_429" });
  expect(calls()).toBe(1);
});

test("secretInError: HTTP исключение не раскрывается", async () => {
  const { readPublic } = await http();
  respond(() => { throw new Error("token=secret-fixture"); });
  expect(await readPublic(request)).toEqual({ status: "technical_error", reason: "request_failed" });
});

test("разрешённые публичные маршруты возвращают тело без пользовательской сессии", async () => {
  const { readPublic } = await http();
  const cases: PublicRead[] = [
    request,
    { source: "ozon", operation: "search", url: "https://www.ozon.ru/search/?text=cable&page=2" },
    { source: "ozon", operation: "search", url: "https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=%2Fsearch%2F%3Ftext%3Dcable%26page%3D2" },
    { source: "yandex_market", operation: "search", url: "https://market.yandex.ru/search?text=cable&page=2" },
    { source: "yandex_market", operation: "card", url: "https://market.yandex.ru/product--cable/123?sku=456&uniqueId=789" },
    { source: "usb_if", operation: "certification", url: "https://www.usb.org/products?search=cable" },
    { source: "thunderbolt", operation: "certification", url: "https://www.thunderbolttechnology.net/products/certified-cables" },
  ];
  respond(() => new Response("товар", { headers: { "content-type": "text/html" } }));
  for (const value of cases) {
    const result = await readPublic(value);
    expect(result.status).toBe("ok");
    if (result.status === "ok") { expect(result.body).toBe("товар"); expect(result.url).toBe(value.url); }
  }
});

test("недопустимые адреса и операции не доходят до HTTP", async () => {
  const { readPublic } = await http();
  const calls = respond(() => new Response("нельзя"));
  for (const value of [
    { ...request, url: "https://www.ozon.ru/cart/" },
    { ...request, url: "https://www.ozon.ru/product/cable-123/?token=secret-fixture" },
    { ...request, url: "https://user:pass@www.ozon.ru/product/cable-123/" },
    { ...request, url: "https://www.ozon.ru:444/product/cable-123/" },
    { ...request, url: "https://example.org/product/cable-123/" },
    { ...request, url: "https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=https%3A%2F%2Fexample.org%2F" },
    { ...request, operation: "search" as const },
    { source: "usb_if" as const, operation: "card" as const, url: "https://www.usb.org/products" },
  ]) expect(await readPublic(value)).toEqual({ status: "blocked", reason: "invalid_request" });
  expect(calls()).toBe(0);
});

test("реестры: публичный ключ модели ограничен, hash не выходит в HTTP URL", async () => {
  const { readPublic, readAddress } = await http();
  const registry: PublicRead = { source: "usb_if", operation: "certification", url: "https://www.usb.org/products#model=Example%20C20" };
  respond(() => new Response("реестр"));
  const result = await readPublic(registry);
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.url).toBe("https://www.usb.org/products");
  expect(readAddress({ ...registry, url: "https://www.usb.org/products#model=person%40example.org" })).toBeNull();
  expect(readAddress({ ...registry, url: "https://www.usb.org/products#model=%ZZ" })).toBeNull();
  expect(readAddress({ source: "thunderbolt", operation: "certification", url: "https://www.thunderbolttechnology.net/products/certified-cables?tid=3#model=Example-C20" })?.hash).toBe("#model=Example-C20");
  expect(readAddress({ source: "thunderbolt", operation: "certification", url: "https://www.thunderbolttechnology.net/product/example-c20" })?.pathname).toBe("/product/example-c20");
});

test("DNS: маршруты браузера не разрешают анонимный HTTP", async () => {
  const { readPublic, readAddress } = await http();
  const calls = respond(() => new Response("DNS"));
  expect(readAddress({ source: "dns", operation: "search", url: "https://www.dns-shop.ru/search/?q=cable&p=2" })?.pathname).toBe("/search/");
  expect(readAddress({ source: "dns", operation: "dns_details", url: "https://www.dns-shop.ru/product/12345678-abcd/cable/" })?.pathname).toBe("/product/12345678-abcd/cable/");
  const result = await readPublic({ source: "dns", operation: "search", url: "https://www.dns-shop.ru/search/?q=cable" } as unknown as PublicRead);
  expect(result).toEqual({ status: "blocked", reason: "invalid_request" });
  expect(calls()).toBe(0);
});

const extractor = String.raw`async () => {
  const status = document.querySelector("[data-captcha]") ? "captcha" : "ok";
  const data = { source: "ozon", status: "empty", offers: [], page: 1, hasNextPage: false, checkedAt: "2027-01-01T00:00:00Z", reasons: [], evidence: [] };
  return { origin: location.origin, status, data };
}`;
const identity: PageIdentity = { targetId: "own-target", pageId: 7, browserGeneration: "generation-a", origin: "https://www.ozon.ru" };
const pageRequest: PageRead<Listing> = { ...request, extractor, decode: fields => fields as Listing, identity };
const names = ["get_server_version", "list_pages", "new_page", "take_snapshot", "evaluate_script", "close_page"].map(name => `mcp__chrome_devtools_${name}`);
type Options = { origin?: string; generationChange?: boolean; replaced?: boolean; foreign?: boolean; noGrant?: boolean; status?: string; dialog?: boolean; throws?: boolean; temporary?: boolean; secret?: boolean; denied?: boolean; envelope?: "native" | "direct"; splitText?: boolean; changedDocument?: boolean; afterForeign?: boolean; evalOrigin?: string; releaseChange?: boolean; afterOrigin?: string; omitInitialPages?: boolean; initialPages?: unknown; omitCreatedPages?: boolean; releaseStamp?: Record<string, unknown> };
function native(options: Options = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let lists = 0;
  let evaluated = false;
  const tool: Tool = {};
  for (const name of names) tool[name] = async args => {
    calls.push({ name, args });
    const short = name.replace("mcp__chrome_devtools_", "");
    if (options.throws) throw new Error("cookie=secret-fixture");
    if (short !== "get_server_version") expect(args.browserGeneration).toBe("generation-a");
    const data: Record<string, unknown> = { agentBrowser: { generation: options.generationChange && short === "list_pages" ? "generation-b" : "generation-a", structured: true, tools: options.noGrant ? names.filter(value => !value.endsWith("evaluate_script")) : names, background: true } };
    let text = "";
    if (short === "get_server_version") {
      const upstreamVersion = options.releaseChange && evaluated ? "1.0.1" : "1.0.0";
      Object.assign(data, { upstreamVersion, pluginVersion: `${upstreamVersion}-y.aaaaaaa`, sourceCommit: "a".repeat(40), buildKind: "release", pid: 1234, startedAt: "2027-01-01T00:00:00Z", nodeVersion: "v22.0.0" }, options.releaseStamp);
      text = JSON.stringify(data);
    }
    if (short === "take_snapshot") data.snapshot = { role: "RootWebArea", id: options.changedDocument && evaluated ? "document-b" : "document-a", url: request.url, children: [] };
    if (short === "list_pages") {
      expect(args.ownership).toBe("mine"); lists++;
      data.pages = options.temporary && lists === 1 ? [] : [{ id: 7, targetId: options.replaced ? "replacement" : "own-target", url: ((evaluated && options.afterOrigin) || options.origin || identity.origin) + "/product/cable-123/", ownership: { state: options.foreign || (evaluated && options.afterForeign) ? "other" : "self" }, ...(options.dialog ? { dialog: { type: "alert" } } : {}) }];
      if (lists === 1 && Object.hasOwn(options, "initialPages")) data.pages = options.initialPages;
      if ((lists === 1 && options.omitInitialPages) || (lists > 1 && options.omitCreatedPages)) delete data.pages;
    }
    if (short === "new_page") { expect(args.url).toBe(request.url); data.createdPage = { id: 7, targetId: "own-target" }; }
    if (short === "evaluate_script") {
      expect(args.pageId).toBe(7); expect(args.dialogAction).toBe("dismiss");
      expect(args.function).toBe(extractor); expect(args.args).toBeUndefined();
      expect(args.sourcePath).toBeUndefined(); expect(args.filePath).toBeUndefined(); expect(args.serviceWorkerId).toBeUndefined();
      evaluated = true;
      const location = { origin: options.evalOrigin ?? "https://www.ozon.ru" };
      const document = { querySelector: () => options.status === "captcha" ? {} : null };
      const result = await new Function("location", "document", `return (${String(args.function)})()`)(location, document);
      if (options.secret) result.data.cookies = "secret-fixture";
      if (options.status) result.status = options.status;
      text = "Script ran on page and returned:\n```json\n" + JSON.stringify(result) + "\n```\nConsole: secret-fixture";
    }
    if (options.denied && short === "evaluate_script") data.errorCode = "PERMISSION_DENIED";
    if (options.envelope === "direct") return { structuredContent: data, content: [{ type: "text", text }] };
    return { details: { structuredContent: data, rawContent: options.splitText ? text.split("\n").map(text => ({ type: "text", text })) : [{ type: "text", text }] } };
  };
  return { tool, calls, wasEvaluated: () => evaluated };
}
for (const stamp of [
  { upstreamVersion: "1.17.0", pluginVersion: "1.17.0-y.aaaaaaa" },
  { upstreamVersion: "1.17.12", pluginVersion: "1.17.12-y.aaaaaaa" },
]) test(`подготовленная привязка использует общий транспорт ${stamp.upstreamVersion}`, async () => {
  const f = native({ temporary: true, releaseStamp: stamp });
  const checked = await checkBrowser(f.tool);
  expect(checked).toEqual({ generation: "generation-a", release: { ...stamp, sourceCommit: "a".repeat(40), buildKind: "release" } });
  if ("status" in checked) return;
  expect((await readPreparedPage(f.tool, { ...pageRequest, identity: undefined }, checked)).status).toBe("ok");
  expect(f.calls.filter(call => call.name.endsWith("new_page"))).toHaveLength(1);
});
for (const stamp of [
  { upstreamVersion: "1.16.9", pluginVersion: "1.16.9-y.aaaaaaa" },
  { upstreamVersion: "2.17.0", pluginVersion: "2.17.0-y.aaaaaaa" },
  { upstreamVersion: "1.17.0", pluginVersion: "1.17.0-y.bbbbbbb" },
]) test(`подготовка ограничена согласованным 1.17.x: ${stamp.pluginVersion}`, async () => {
  const f = native({ releaseStamp: stamp });
  const result = await checkBrowser(f.tool);
  expect(result).toMatchObject({ status: "stopped", reason: "unsupported" });
  expect("diagnostics" in result && result.diagnostics).toContainEqual({ field: "browser_diagnostic", value: "guard:get_server_version:invalid_release" });
  expect(f.calls.map(call => call.name)).toEqual([names[0]]);
});
async function browser() {
  expect(await Bun.file(new URL("../src/browser.ts", import.meta.url)).exists(), "Нужен модуль нативного чтения").toBe(true);
  return import("../src/browser.ts");
}
for (const [name, options, reason] of [
  ["wrongOrigin", { origin: "https://example.org" }, "origin_changed"],
  ["changedGeneration", { generationChange: true }, "generation_changed"],
  ["replacedTarget", { replaced: true }, "target_lost"],
  ["noGrant", { noGrant: true }, "permission_lost"],
  ["foreign", { foreign: true }, "ownership_lost"],
  ["dialog", { dialog: true }, "uncertain_outcome"],
  ["secretInError", { throws: true }, "uncertain_outcome"],
  ["denied", { denied: true }, "denied"],
  ["смена документа", { changedDocument: true }, "uncertain_outcome"],
  ["origin внутри функции", { evalOrigin: "https://example.org" }, "origin_changed"],
  ["origin после чтения", { afterOrigin: "https://example.org" }, "origin_changed"],
  ["смена выпуска", { releaseChange: true }, "unsupported"],
] as const) test(name + ": останавливает проход без подмены цели и повторов", async () => {
  const { readPage } = await browser();
  const fixture = native(options);
  expect(await readPage(fixture.tool, pageRequest)).toMatchObject({ status: "stopped", reason });
  expect(fixture.calls.filter(call => call.name.endsWith("new_page"))).toHaveLength(0);
  expect(fixture.calls.filter(call => call.name.endsWith("evaluate_script")).length).toBeLessThanOrEqual(1);
});

test("статическая функция исполняется как переданный JS и возвращает только поля товара", async () => {
  const { readPage } = await browser();
  const fixture = native({ secret: true });
  const result = await readPage(fixture.tool, pageRequest);
  expect(result.status).toBe("ok");
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  if (result.status === "ok") expect(result.data.status).toBe("empty");
  expect(fixture.calls[0].name).toBe("mcp__chrome_devtools_get_server_version");
  expect(fixture.wasEvaluated()).toBe(true);
  expect(fixture.calls.filter(call => call.name.endsWith("close_page"))).toHaveLength(0);
});

test("captcha: оставляет временную вкладку и возобновляет только ту же цель", async () => {
  const { readPage, resumePage } = await browser();
  const fixture = native({ temporary: true, status: "captcha" });
  const result = await readPage(fixture.tool, { ...pageRequest, identity: undefined });
  expect(result.status).toBe("paused");
  expect(fixture.calls.filter(call => call.name.endsWith("close_page"))).toHaveLength(0);
  if (result.status === "paused") {
    expect(result.paused.identity).toEqual(identity);
    expect(await resumePage(native({ replaced: true }).tool, result.paused)).toMatchObject({ status: "stopped", reason: "target_lost" });
    expect((await resumePage(native().tool, result.paused)).status).toBe("ok");
  }
});

test("closeOnlyOwnTemporary: закрывает только свежую свою временную цель", async () => {
  const { readPage } = await browser();
  const fixture = native({ temporary: true });
  expect((await readPage(fixture.tool, { ...pageRequest, identity: undefined })).status).toBe("ok");
  expect(fixture.calls.filter(call => call.name.endsWith("close_page")).map(call => call.args.pageId)).toEqual([7]);
});

test("штатный многочастный текст evaluate_script разбирается без консоли", async () => {
  const { readPage } = await browser();
  const result = await readPage(native({ splitText: true }).tool, pageRequest);
  expect(result.status).toBe("ok");
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
});

test("потеря владения временной вкладкой не даёт закрыть её", async () => {
  const { readPage } = await browser();
  const fixture = native({ temporary: true, afterForeign: true });
  expect(await readPage(fixture.tool, { ...pageRequest, identity: undefined })).toMatchObject({ status: "stopped", reason: "ownership_lost" });
  expect(fixture.calls.filter(call => call.name.endsWith("close_page"))).toHaveLength(0);
});

test("login: сохраняет вкладку для ручного продолжения", async () => {
  const { readPage } = await browser();
  const fixture = native({ temporary: true, status: "login" });
  const result = await readPage(fixture.tool, { ...pageRequest, identity: undefined });
  expect(result.status).toBe("paused");
  if (result.status === "paused") expect(result.paused.reason).toBe("login");
  expect(fixture.calls.filter(call => call.name.endsWith("close_page"))).toHaveLength(0);
});

test("недоступный grant сообщает конкретную операцию без сырых ошибок", async () => {
  const { readPage } = await browser();
  const result = await readPage(native({ noGrant: true }).tool, pageRequest);
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") {
    expect(result.evidence.some(item => item.field === "browser_requirement" && item.value.includes("evaluate_script"))).toBe(true);
    expect(JSON.stringify(result)).not.toContain("secret-fixture");
  }
});

test("пустой mine без поля pages допускает первую фоновую вкладку", async () => {
  const { readPage } = await browser();
  const fixture = native({ omitInitialPages: true });
  const result = await readPage(fixture.tool, { ...pageRequest, identity: undefined });
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.data.status).toBe("empty");
  expect(fixture.calls.filter(call => call.name.endsWith("new_page"))).toHaveLength(1);
  expect(fixture.calls.filter(call => call.name.endsWith("close_page"))).toHaveLength(1);
});

for (const initialPages of [null, {}, "pages", 0]) test(`некорректный mine ${JSON.stringify(initialPages)} не создаёт вкладку`, async () => {
  const { readPage } = await browser();
  const fixture = native({ initialPages });
  expect(await readPage(fixture.tool, { ...pageRequest, identity: undefined })).toMatchObject({ status: "stopped", reason: "unsupported" });
  expect(fixture.calls.filter(call => call.name.endsWith("new_page"))).toHaveLength(0);
});

test("отсутствующий pages после создания не подтверждает владение новой целью", async () => {
  const { readPage } = await browser();
  const fixture = native({ omitInitialPages: true, omitCreatedPages: true });
  expect(await readPage(fixture.tool, { ...pageRequest, identity: undefined })).toMatchObject({ status: "stopped", reason: "target_lost" });
  expect(fixture.wasEvaluated()).toBe(false);
  expect(fixture.calls.filter(call => call.name.endsWith("close_page"))).toHaveLength(0);
});

for (const [name, releaseStamp] of [
  ["нечисловой upstream", { upstreamVersion: "latest" }],
  ["некорректный semver", { upstreamVersion: "01.0.0", pluginVersion: "01.0.0-y.aaaaaaa" }],
  ["короткий SHA", { sourceCommit: "aaaaaaa" }],
  ["не hex SHA", { sourceCommit: "z".repeat(40), pluginVersion: "1.0.0-y.zzzzzzz" }],
  ["чужой upstream в plugin", { pluginVersion: "2.0.0-y.aaaaaaa" }],
  ["чужой SHA в plugin", { pluginVersion: "1.0.0-y.bbbbbbb" }],
  ["development", { buildKind: "development" }],
] as const) test(`недоверенный release stamp: ${name}`, async () => {
  const { readPage } = await browser();
  const fixture = native({ releaseStamp });
  expect(await readPage(fixture.tool, pageRequest)).toMatchObject({ status: "stopped", reason: "unsupported" });
  expect(fixture.calls.filter(call => call.name.endsWith("list_pages"))).toHaveLength(0);
  expect(fixture.wasEvaluated()).toBe(false);
});

test("согласованный другой release не требует фиксированного pin", async () => {
  const { readPage } = await browser();
  const fixture = native({ releaseStamp: { upstreamVersion: "12.34.56", sourceCommit: "b".repeat(40), pluginVersion: "12.34.56-y.bbbbbbb", buildKind: "release" } });
  expect((await readPage(fixture.tool, pageRequest)).status).toBe("ok");
  expect(fixture.calls[0].name).toBe("mcp__chrome_devtools_get_server_version");
});

test("Маркет: реальные card и product ссылки с безопасными identity-параметрами", async () => {
  const { readPublic } = await http();
  respond(() => new Response("карточка"));
  for (const url of [
    "https://market.yandex.ru/card/kabel-usb4/123456789?sku=111&uniqueId=222&wareId=abc_123&offerid=abc_123&nid=333",
    "https://market.yandex.ru/product/kabel-usb4/123456789",
    "https://market.yandex.ru/card/%D0%BA%D0%B0%D0%B1%D0%B5%D0%BB%D1%8C-usb4/123456789",
    "https://market.yandex.ru/product/%D0%BA%D0%B0%D0%B1%D0%B5%D0%BB%D1%8C-usb4/123456789/",
  ]) {
    const result = await readPublic({ source: "yandex_market", operation: "card", url });
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.url).toBe(url);
  }
});

test("новые маршруты Маркета не разрешают произвольные сегменты и параметры", async () => {
  const { readPublic } = await http();
  const calls = respond(() => new Response("нельзя"));
  for (const path of ["/card/a%2Fb/123", "/card/a%252Fb/123", "/card/%ZZ/123", "/card/cable/no-id", "/card/cable/123/cart", "/card/" + "a".repeat(201) + "/123", "/card/cable/123?token=x", "/product/cable/123?sku=a&sku=b"]) {
    expect(await readPublic({ source: "yandex_market", operation: "card", url: "https://market.yandex.ru" + path })).toEqual({ status: "blocked", reason: "invalid_request" });
  }
  expect(calls()).toBe(0);
});

test("DNS: прямая карточка по 16 hex без slug", async () => {
  const { readAddress } = await http();
  expect(readAddress({ source: "dns", operation: "card", url: "https://www.dns-shop.ru/product/0123456789abcdef/" })?.pathname).toBe("/product/0123456789abcdef/");
  expect(readAddress({ source: "dns", operation: "card", url: "https://www.dns-shop.ru/product/0123456789abcdeg/" })).toBeNull();
});

test("Composer: нормализованный вложенный API не читается", async () => {
  const { readPublic } = await http();
  const calls = respond(() => new Response("нельзя"));
  for (const inner of [
    "/x/../api/composer-api.bx/page/json/v2?url=%2Fsearch%2F%3Ftext%3Dcable",
    "/x/%2e%2e/api/composer-api.bx/page/json/v2?url=%2Fsearch%2F%3Ftext%3Dcable",
    "/x/../api/other?url=%2Fsearch%2F",
  ]) {
    const result = await readPublic({ source: "ozon", operation: "search", url: "https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=" + encodeURIComponent(inner) });
    expect(result).toEqual({ status: "blocked", reason: "invalid_request" });
  }
  expect(calls()).toBe(0);
});

test("не принимает недоверенный прямой envelope вместо native details", async () => {
  const { readPage } = await browser();
  expect(await readPage(native({ envelope: "direct" }).tool, pageRequest)).toMatchObject({ status: "stopped", reason: "unsupported" });
});

test("resume отвергает новый документ того же URL до evaluate", async () => {
  const { readPage, resumePage } = await browser();
  const paused = await readPage(native({ status: "captcha" }).tool, pageRequest);
  expect(paused.status).toBe("paused");
  if (paused.status !== "paused") return;
  const next = native();
  const snapshot = next.tool.mcp__chrome_devtools_take_snapshot;
  next.tool.mcp__chrome_devtools_take_snapshot = async args => {
    const result = await snapshot(args) as { details: { structuredContent: { snapshot: { id: string } } } };
    result.details.structuredContent.snapshot.id = "new-document";
    return result;
  };
  expect(await resumePage(next.tool, paused.paused)).toMatchObject({ status: "stopped", reason: "uncertain_outcome" });
  expect(next.wasEvaluated()).toBe(false);
  expect(next.calls.filter(call => /new_page|close_page/.test(call.name))).toEqual([]);
});

for (const options of [{ denied: true }, { throws: true }]) test(`остановка сообщает безопасную операцию ${JSON.stringify(options)}`, async () => {
  const { readPage } = await browser();
  const result = await readPage(native(options).tool, pageRequest);
  expect(result.status).toBe("stopped");
  if (result.status !== "stopped") return;
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_operation", value: options.denied ? "evaluate_script: PERMISSION_DENIED" : "get_server_version: uncertain_outcome", url: request.url }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
});
const nativeFailures = [
  ["PERMISSION_DENIED", "denied"],
  ["BROWSER_CALL_UNCERTAIN", "uncertain_outcome"],
  ["CANCELLED", "cancelled"],
  ["TAB_LIST_REQUIRED", "uncertain_outcome"],
  ["SESSION_IN_USE", "uncertain_outcome"],
  ["BROWSER_POOL_CLOSED", "uncertain_outcome"],
  ["BROWSER_BOOTSTRAP_FAILED", "uncertain_outcome"],
  ["BROWSER_VERSION_MISMATCH", "uncertain_outcome"],
  ["BROWSER_CATALOG_MISMATCH", "uncertain_outcome"],
  ["BROWSER_PROFILE_UNSUPPORTED", "uncertain_outcome"],
  ["INVALID_BROWSER_ARGUMENTS", "uncertain_outcome"],
  ["EVALUATE_SCRIPT_SYNTAX_ERROR", "uncertain_outcome"],
] as const;
function failedNative(errorCode: unknown, marker: string, guard?: string) {
  const fixture = native();
  fixture.tool.mcp__chrome_devtools_list_pages = async args => {
    fixture.calls.push({ name: "mcp__chrome_devtools_list_pages", args });
    const meta = { generation: guard === "generation" ? "generation-b" : "generation-a", structured: guard !== "unsupported", tools: guard === "grants" ? names.filter(name => !name.endsWith("evaluate_script")) : names };
    const data = { agentBrowser: meta, ...(errorCode === undefined ? {} : { errorCode }), reconnected: guard === "reconnected", message: "PERMISSION_DENIED cookie=secret-fixture", url: "https://example.org/secret-fixture", pages: [{ id: 999, targetId: "secret-fixture" }] };
    return { ...(marker === "isError" || marker === "hasError" ? { [marker]: true } : {}), details: { ...(marker === "detailsOnly" ? { isError: true } : {}), structuredContent: data, rawContent: "secret-fixture" } };
  };
  return fixture;
}
for (const [code, reason] of nativeFailures) for (const marker of ["isError", "hasError", "detailsOnly", "codeOnly"]) test(`нативный сбой ${code}, ${marker}: безопасная атрибуция без повторов`, async () => {
  const { readPage } = await browser();
  const fixture = failedNative(code, marker);
  const result = await readPage(fixture.tool, pageRequest);
  expect(result).toMatchObject({ status: "stopped", reason });
  if (result.status === "stopped") {
    expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_operation", value: `list_pages: ${code}`, url: request.url }));
    expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: `response:list_pages:${code}` }));
  }
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(fixture.calls.map(call => call.name)).toEqual([names[0], names[1]]);
});
for (const code of [undefined, null, 42, {}, ["PERMISSION_DENIED"], "PERMISSION_DENIED cookie=secret-fixture", "TOKEN_SECRET_FIXTURE_ABCDEF", "toString", "constructor"]) test(`неизвестный код не отражается: ${JSON.stringify(code)}`, async () => {
  const { readPage } = await browser();
  const result = await readPage(failedNative(code, "hasError").tool, pageRequest);
  expect(result).toMatchObject({ status: "stopped", reason: "uncertain_outcome" });
  if (result.status === "stopped") {
    expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_operation", value: "list_pages: unknown", url: request.url }));
    expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: code === undefined ? "response:list_pages:missing_code" : "response:list_pages:unknown_code" }));
  }
  expect(JSON.stringify(result)).not.toMatch(/secret-fixture|TOKEN_SECRET|toString/);
});
for (const [guard, reason] of [["generation", "generation_changed"], ["reconnected", "generation_changed"], ["grants", "permission_lost"], ["unsupported", "unsupported"]] as const) test(`ошибка не обходит защиту ${guard}`, async () => {
  const { readPage } = await browser();
  const fixture = failedNative("PERMISSION_DENIED", "hasError", guard);
  const result = await readPage(fixture.tool, pageRequest);
  expect(result).toMatchObject({ status: "stopped", reason });
  if (result.status === "stopped") expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_operation", value: "list_pages: PERMISSION_DENIED", url: request.url }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(fixture.calls.map(call => call.name)).toEqual([names[0], names[1]]);
});
test("AbortError остаётся отменой без повтора", async () => {
  const { readPage } = await browser();
  const fixture = native();
  fixture.tool.mcp__chrome_devtools_list_pages = async () => { throw new DOMException("secret-fixture", "AbortError"); };
  const result = await readPage(fixture.tool, pageRequest);
  expect(result).toMatchObject({ status: "stopped", reason: "cancelled" });
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
});
for (const [options, expected] of [
  [{ origin: "https://example.org/secret-fixture" }, "guard:list_pages:origin_changed"],
  [{ generationChange: true }, "guard:list_pages:generation_changed"],
  [{ replaced: true }, "guard:list_pages:target_lost"],
  [{ noGrant: true }, "guard:get_server_version:missing_grant"],
  [{ foreign: true }, "guard:list_pages:ownership_lost"],
  [{ dialog: true }, "guard:list_pages:dialog"],
  [{ throws: true }, "call:get_server_version:exception"],
  [{ changedDocument: true }, "guard:take_snapshot:document_changed"],
  [{ evalOrigin: "https://example.org/secret-fixture" }, "guard:evaluate_script:origin_changed"],
  [{ releaseChange: true }, "guard:get_server_version:release_changed"],
  [{ releaseStamp: { buildKind: "secret-fixture" } }, "guard:get_server_version:invalid_release"],
  [{ initialPages: {} }, "response:list_pages:malformed_response"],
  [{ envelope: "direct" }, "response:get_server_version:malformed_response"],
  [{ status: "dialog" }, "guard:evaluate_script:dialog"],
] as [Options, string][]) test(`диагностика сохраняет локальную причину ${expected}`, async () => {
  const { readPage } = await browser();
  const fixture = native(options);
  const result = await readPage(fixture.tool, pageRequest);
  expect(result.status).toBe("stopped");
  if (result.status !== "stopped") return;
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: expected, url: request.url }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(fixture.calls.filter(call => /new_page|close_page/.test(call.name))).toEqual([]);
});
for (const [kind, expected] of [
  ["abort", "call:list_pages:cancelled"],
  ["exception", "call:list_pages:exception"],
  ["missing_function", "guard:get_server_version:missing_function"],
  ["reconnect", "guard:list_pages:reconnected"],
  ["meta", "response:list_pages:malformed_response"],
  ["grants", "guard:list_pages:invalid_grants"],
  ["snapshot_dialog", "guard:take_snapshot:dialog"],
  ["snapshot_url", "guard:take_snapshot:snapshot_url_mismatch"],
  ["first_url", "guard:list_pages:first_url_rejected"],
  ["href", "guard:list_pages:href_changed"],
  ["decode", "guard:evaluate_script:decode_failed"],
  ["raw", "response:evaluate_script:extraction_failed"],
] as const) test(`диагностика не раскрывает повреждённые данные ${kind}`, async () => {
  const { readPage } = await browser();
  const f = native();
  for (const short of ["list_pages", "take_snapshot", "evaluate_script"] as const) {
    const key = `mcp__chrome_devtools_${short}`;
    const original = f.tool[key];
    f.tool[key] = async args => {
      if (short === "list_pages" && kind === "abort") throw new DOMException("secret-fixture", "AbortError");
      if (short === "list_pages" && kind === "exception") { const error = new Error("secret-fixture"); error.name = "secret-fixture"; throw error; }
      const result = await original(args) as { details: { structuredContent: Record<string, any>; rawContent: unknown } };
      const data = result.details.structuredContent;
      if (short === "list_pages") {
        if (kind === "reconnect") data.reconnected = true;
        if (kind === "meta") data.agentBrowser = "secret-fixture";
        if (kind === "grants") data.agentBrowser.tools = ["secret-fixture", 42];
        if (kind === "first_url" || (kind === "href" && f.wasEvaluated())) data.pages[0].url = "https://www.ozon.ru/product/secret-fixture-999/";
      }
      if (short === "take_snapshot") {
        if (kind === "snapshot_dialog") data.snapshot.children = [{ role: "dialog", id: "secret-fixture" }];
        if (kind === "snapshot_url") data.snapshot.url = "https://www.ozon.ru/product/secret-fixture-999/";
      }
      if (short === "evaluate_script" && kind === "raw") result.details.rawContent = "secret-fixture";
      return result;
    };
  }
  if (kind === "missing_function") delete f.tool.mcp__chrome_devtools_evaluate_script;
  const result = await readPage(f.tool, { ...pageRequest, decode: kind === "decode" ? () => { throw new Error("secret-fixture"); } : pageRequest.decode });
  expect(result.status).toBe("stopped");
  if (result.status !== "stopped") return;
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: expected }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.calls.filter(call => /new_page|close_page/.test(call.name))).toEqual([]);
  expect(f.calls.filter(call => call.name.endsWith("evaluate_script")).length).toBeLessThanOrEqual(1);
});
test("отказ версии и отсутствующий grant сохраняют обе причины и реальную операцию", async () => {
  const { readPage } = await browser();
  const f = native({ noGrant: true });
  const version = f.tool.mcp__chrome_devtools_get_server_version;
  f.tool.mcp__chrome_devtools_get_server_version = async args => {
    const result = await version(args) as { details: { structuredContent: Record<string, unknown> } };
    Object.assign(result.details.structuredContent, { errorCode: "PERMISSION_DENIED", diagnostic: { stage: "secret-fixture", message: "secret-fixture" }, errorMessage: "secret-fixture" });
    return result;
  };
  const result = await readPage(f.tool, pageRequest);
  expect(result).toMatchObject({ status: "stopped", reason: "permission_lost" });
  if (result.status !== "stopped") return;
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_operation", value: "get_server_version: PERMISSION_DENIED" }));
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: "response:get_server_version:PERMISSION_DENIED" }));
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: "guard:get_server_version:missing_grant" }));
  expect(result.evidence.find(item => item.field === "browser_requirement")?.value).toContain("evaluate_script");
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.calls.map(call => call.name)).toEqual([names[0]]);
});
for (const [createdPage, expected] of [
  [{ id: 91, targetId: "secret-fixture" }, "reported"],
  [{ id: -1, targetId: "secret-fixture" }, "unknown"],
  [{ id: 91, targetId: "secret-fixture invalid" }, "unknown"],
  [undefined, "unknown"],
] as const) test(`ошибка создания сообщает только наличие корректной подсказки ${expected}`, async () => {
  const { readPage } = await browser();
  const f = native({ temporary: true });
  const create = f.tool.mcp__chrome_devtools_new_page;
  f.tool.mcp__chrome_devtools_new_page = async args => {
    const result = await create(args) as { details: { structuredContent: Record<string, unknown>; rawContent?: unknown } };
    Object.assign(result.details.structuredContent, { errorCode: "BROWSER_CALL_UNCERTAIN", createdPage, diagnostic: { stage: "constructor", message: "secret-fixture" }, errorMessage: "secret-fixture" });
    result.details.rawContent = "secret-fixture";
    return result;
  };
  const result = await readPage(f.tool, { ...pageRequest, identity: undefined });
  expect(result).toMatchObject({ status: "stopped", reason: "uncertain_outcome" });
  if (result.status !== "stopped") return;
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_created", value: expected }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.calls.map(call => call.name.replace("mcp__chrome_devtools_", "")).filter(name => ["new_page", "close_page"].includes(name))).toEqual(["new_page"]);
});
for (const [mode, expected] of [["exception", "unknown"], ["envelope", "unknown"], ["metadata", "reported"]] as const) test(`ошибка создания до подтверждения ответа ${mode} не разрешает повтор или закрытие`, async () => {
  const { readPage } = await browser();
  const f = native({ temporary: true });
  const create = f.tool.mcp__chrome_devtools_new_page;
  f.tool.mcp__chrome_devtools_new_page = async args => {
    const result = await create(args) as { details: { structuredContent: Record<string, unknown> } };
    if (mode === "exception") throw new Error("secret-fixture");
    if (mode === "envelope") return { secret: "secret-fixture" };
    result.details.structuredContent.agentBrowser = "secret-fixture";
    result.details.structuredContent.createdPage = { id: 91, targetId: "secret-fixture" };
    return result;
  };
  const result = await readPage(f.tool, { ...pageRequest, identity: undefined });
  expect(result.status).toBe("stopped");
  if (result.status !== "stopped") return;
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_created", value: expected }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.calls.map(call => call.name.replace("mcp__chrome_devtools_", ""))).toEqual(["get_server_version", "list_pages", "new_page"]);
});
for (const [stage, expected] of [
  ["setup", "setup"], ["admission", "admission"], ["queue", "queue"], ["availability", "availability"],
  ["validation", "validation"], ["response", "response"], ["tool", "tool"],
  ["constructor", "unknown"], ["navigation", "unknown"], ["response:secret-fixture", "unknown"], [42, "unknown"],
] as const) test(`стадия протокола ограничена конечным списком ${stage}`, async () => {
  const { readPage } = await browser();
  const f = failedNative("BROWSER_CALL_UNCERTAIN", "hasError");
  const list = f.tool.mcp__chrome_devtools_list_pages;
  f.tool.mcp__chrome_devtools_list_pages = async args => {
    const result = await list(args) as { details: { structuredContent: Record<string, unknown> } };
    result.details.structuredContent.diagnostic = { stage, message: "secret-fixture" };
    return result;
  };
  const result = await readPage(f.tool, pageRequest);
  expect(result.status).toBe("stopped");
  if (result.status !== "stopped") return;
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "browser_stage", value: expected }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.calls.map(call => call.name)).toEqual([names[0], names[1]]);
});
const arrivals = [
  ["dns", "search", "https://www.dns-shop.ru/search/?q=cable&p=1", "https://www.dns-shop.ru/search/?q=cable&category=0123456789abcdef"],
  ["dns", "search", "https://www.dns-shop.ru/search/?q=cable&p=1", "https://www.dns-shop.ru/catalog/0123456789abcdef/cables/?q=cable&stock=now-today-tomorrow-later-out_of_stock&order=popular"],
  ["yandex_market", "card", "https://market.yandex.ru/card/cable/123?sku=456&wareId=abcdefghijklmnopqrstuv", "https://market.yandex.ru/card/cable/123?sku=456&do-waremd5=abcdefghijklmnopqrstuv&nid=123"],
  ["ozon", "search", "https://www.ozon.ru/search/?text=cable&page=1", "https://www.ozon.ru/search/?from_global=true&text=cable"],
  ["ozon", "search", "https://www.ozon.ru/search/?text=cable&page=1", "https://www.ozon.ru/search/?__rr=1&from_global=true&text=cable"],
  ["ozon", "search", "https://www.ozon.ru/search/?text=cable&page=1", "https://www.ozon.ru/search/?text=cable&from_global=true&__rr=1"],
  ["ozon", "search", "https://www.ozon.ru/search/?text=cable&page=1", "https://www.ozon.ru/category/cables/usb/?__rr=1&abt_att=1&brand_was_predicted=true&category_was_predicted=true&deny_category_prediction=true&text=cable"],
  ["ozon", "search", "https://www.ozon.ru/search/?text=cable&page=1", "https://www.ozon.ru/category/cables-123/?category_was_predicted=true&deny_category_prediction=true&text=cable"],
  ["ozon", "card", "https://www.ozon.ru/product/cable-123/", "https://www.ozon.ru/product/cable-123/?sh=Abc_123-xyz"],
] as const;
for (const landing of [
  "https://www.ozon.ru/search/?text=cable&page=1&__rr=1&abt_att=1",
  "https://www.ozon.ru/category/cables-123/brand-456/?brand_was_predicted=true&category_was_predicted=true&deny_category_prediction=true&text=cable",
]) test(`наблюдаемые service-пары не меняют snapshot pin ${landing}`, async () => {
  const { readPage } = await browser();
  const { readAddress } = await http();
  const initial = "https://www.ozon.ru/search/?text=cable&page=1";
  const f = landingFixture(initial, landing, landing, initial);
  expect((await readPage(f.tool, { ...pageRequest, operation: "search", url: initial, identity: undefined })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(true);
  expect(readAddress({ source: "ozon", operation: "search", url: landing })).toBeNull();
});
const marketCard = "https://market.yandex.ru/card/cable/123";
for (const [initial, landed] of [
  [marketCard + "?do-waremd5=abcdefghijklmnopqrstuv", marketCard + "?wareId=abcdefghijklmnopqrstuv&nid=123"],
  [marketCard + "?do-waremd5=abcdefghijklmnopqrstuv", marketCard + "?do-waremd5=abcdefghijklmnopqrstuv&nid=123"],
] as const) test(`Маркет сохраняет точный offer alias ${landed}`, async () => {
  const { readPage } = await browser();
  const f = landingFixture(initial, landed);
  expect((await readPage(f.tool, { ...pageRequest, source: "yandex_market", operation: "card", url: initial, identity: undefined })).status).toBe("ok");
});
for (const query of [
  "offerid=other&do-waremd5=abcdefghijklmnopqrstuv",
  "wareId=other&do-waremd5=abcdefghijklmnopqrstuv",
  "wareId=one&offerid=two",
]) test(`Маркет конфликт alias не доходит до HTTP ${query}`, async () => {
  const { readPublic } = await http();
  const calls = respond(() => new Response("нельзя"));
  expect(await readPublic({ source: "yandex_market", operation: "card", url: marketCard + "?" + query })).toEqual({ status: "blocked", reason: "invalid_request" });
  expect(calls()).toBe(0);
});
for (const landed of [
  marketCard + "?sku=456&uniqueId=999",
  marketCard + "?sku=456&sku=456",
  marketCard + "?sku=456&do-waremd5=short",
  marketCard + "?sku=456&nid=letters",
  marketCard + "?sku=456&wareId=abcdefghijklmnopqrstuv&do-waremd5=zzzzzzzzzzzzzzzzzzzzzz",
  marketCard + "?nid=123",
]) test(`Маркет не принимает новую или потерянную identity ${landed}`, async () => {
  const { readPage } = await browser();
  const initial = marketCard + "?sku=456";
  const f = landingFixture(initial, landed);
  expect((await readPage(f.tool, { ...pageRequest, source: "yandex_market", operation: "card", url: initial, identity: undefined })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
for (const [source, operation, initial, landed] of arrivals) test(`канонический URL не разрешён как новый запрос ${landed}`, async () => {
  const { readAddress } = await http();
  if (source === "yandex_market") return;
  expect(readAddress({ source, operation, url: landed })).toBeNull();
  const { readPage } = await browser();
  const duplicate = new URL(landed);
  const [key, value] = [...duplicate.searchParams][0];
  duplicate.searchParams.append(key, value);
  const f = landingFixture(initial, duplicate.href);
  expect((await readPage(f.tool, { ...pageRequest, source, operation, url: initial, identity: undefined })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
function landingFixture(initial: string, landing: string, snapshot = landing, after = landing, status?: string, resuming = false) {
  const f = native({ temporary: !resuming, status, evalOrigin: new URL(initial).origin });
  for (const name of ["new_page", "list_pages", "take_snapshot"] as const) {
    const key = `mcp__chrome_devtools_${name}`;
    const original = f.tool[key];
    f.tool[key] = async args => {
      const result = await original(name === "new_page" ? { ...args, url: request.url } : args) as { details: { structuredContent: { pages?: { url: string }[]; snapshot: { url: string } } } };
      const data = result.details.structuredContent;
      if (name === "list_pages") for (const page of data.pages ?? []) page.url = f.wasEvaluated() ? after : landing;
      if (name === "take_snapshot") data.snapshot.url = snapshot;
      return result;
    };
  }
  return f;
}
const brandSearch = "https://www.ozon.ru/search/?text=сироп+Acme&page=1";
const brandLanding = "https://www.ozon.ru/search/?text=сироп+Acme&from_global=true&deny_category_prediction=true&brand_was_predicted=true&brand=123";
for (const brand of ["Acme", "ＡＣＭＥ", " acme "]) test(`предсказанный бренд допускается только как целое обозначение ${brand}`, async () => {
  const f = landingFixture(brandSearch, brandLanding);
  expect((await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch, identity: undefined, ozonBrand: brand })).status).toBe("ok");
  expect(f.wasEvaluated()).toBe(true);
});
for (const text of ["сиропAcme", "сироп Acme2", "сироп ЖAcme", "сироп AcmeЖ", "сироп 𐐀Acme", "сироп Acme𐐀"]) test(`Unicode границы бренда ${text}`, async () => {
  const initial = new URL(brandSearch);
  initial.searchParams.set("text", text);
  const landing = new URL(brandLanding);
  landing.searchParams.set("text", text);
  const f = landingFixture(initial.href, landing.href);
  expect((await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: initial.href, identity: undefined, ozonBrand: "Acme" })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
test("бренд допускает эквивалентное кодирование и порядок только при первом наблюдении", async () => {
  const landing = "https://www.ozon.ru/search/?brand=123&brand_was_predicted=true&deny_category_prediction=true&from_global=true&text=%D1%81%D0%B8%D1%80%D0%BE%D0%BF%20Acme";
  const f = landingFixture(brandSearch, landing);
  expect((await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch, identity: undefined, ozonBrand: "Acme" })).status).toBe("ok");
});
for (const brand of [undefined, "", "Acm", "сироп Acme extra", "Other"]) test(`фильтр не доказывает явный бренд ${brand}`, async () => {
  const f = landingFixture(brandSearch, brandLanding);
  expect((await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch, identity: undefined, ozonBrand: brand })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
for (const key of ["text", "from_global", "deny_category_prediction", "brand_was_predicted", "brand"]) for (const mutation of ["missing", "invalid", "duplicate"]) test(`обязательный бренд-профиль ${key} ${mutation}`, async () => {
  const landing = new URL(brandLanding);
  if (mutation === "missing") landing.searchParams.delete(key);
  if (mutation === "invalid") landing.searchParams.set(key, "secret-fixture");
  if (mutation === "duplicate") landing.searchParams.append(key, landing.searchParams.get(key)!);
  const f = landingFixture(brandSearch, landing.href);
  const result = await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch, identity: undefined, ozonBrand: "Acme" });
  expect(result.status).toBe("stopped");
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.wasEvaluated()).toBe(false);
});
for (const suffix of ["&page=1", "&__rr=1", "&abt_att=1", "&category_was_predicted=true", "&seller=secret-fixture", "&constructor=secret-fixture", "&__proto__=secret-fixture"]) test(`бренд-профиль не принимает лишние ключи ${suffix}`, async () => {
  const f = landingFixture(brandSearch, brandLanding + suffix);
  const result = await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch, identity: undefined, ozonBrand: "Acme" });
  expect(result.status).toBe("stopped");
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.wasEvaluated()).toBe(false);
});
test("полный выход из фильтра сохраняет прежний общий поиск", async () => {
  const landing = "https://www.ozon.ru/search/?text=сироп+Acme&from_global=true";
  const f = landingFixture(brandSearch, landing);
  expect((await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch, identity: undefined, ozonBrand: "Acme" })).status).toBe("ok");
});
test("пятнадцать цифр бренда допускаются без числового преобразования", async () => {
  const landing = brandLanding.replace("brand=123", "brand=123456789012345");
  const f = landingFixture(brandSearch, landing);
  expect((await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch, identity: undefined, ozonBrand: "Acme" })).status).toBe("ok");
});
test("бренд-профиль сохраняет закрепление через паузу", async () => {
  const { resumePage } = await browser();
  const request = { ...pageRequest, operation: "search" as const, url: brandSearch, identity: undefined, ozonBrand: "Acme" };
  const paused = await readPreparedPage(landingFixture(brandSearch, brandLanding, brandLanding, brandLanding, "captcha").tool, request);
  expect(paused.status).toBe("paused");
  if (paused.status !== "paused") return;
  const same = landingFixture(brandSearch, brandLanding, brandLanding, brandLanding, undefined, true);
  expect((await resumePage(same.tool, paused.paused)).status).toBe("ok");
  const changed = brandLanding.replace("brand=123", "brand=456");
  const f = landingFixture(brandSearch, changed, changed, changed, undefined, true);
  const result = await resumePage(f.tool, paused.paused);
  expect(result.status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
  expect(f.calls.filter(call => call.name.endsWith("new_page") || call.name.endsWith("close_page"))).toEqual([]);
});
for (const value of ["0", "01", "1234567890123456", "123,456"]) test(`формат ID бренда ограничен ${value}`, async () => {
  const f = landingFixture(brandSearch, brandLanding.replace("brand=123", `brand=${value}`));
  const result = await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch, identity: undefined, ozonBrand: "Acme" });
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") expect(result.evidence).toContainEqual(expect.objectContaining({ field: "ozon_parameters", value: "text:valid,from_global:valid,deny_category_prediction:valid,brand_was_predicted:valid,brand:invalid" }));
});
for (const phase of ["snapshot", "after", "appearance"]) test(`бренд закрепляется с первого наблюдения ${phase}`, async () => {
  const changed = brandLanding.replace("brand=123", "brand=456");
  const f = landingFixture(brandSearch, phase === "appearance" ? brandSearch : brandLanding, phase === "snapshot" ? changed : brandLanding, phase === "after" ? changed : brandLanding);
  expect((await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch, identity: undefined, ozonBrand: "Acme" })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(phase === "after");
});
test("бренд-профиль не становится входным URL и не заменяет page=2", async () => {
  const { readAddress } = await http();
  expect(readAddress({ source: "ozon", operation: "search", url: brandLanding })).toBeNull();
  const f = landingFixture(brandSearch, brandLanding);
  expect((await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: brandSearch.replace("page=1", "page=2"), identity: undefined, ozonBrand: "Acme" })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
const ozonCategorySearch = "https://www.ozon.ru/search/?text=cable&page=1";
const ozonCategoryLanding = "https://www.ozon.ru/category/cables-123/?category_was_predicted=true&deny_category_prediction=true&text=cable";
for (const [suffix, reason, profile] of [
  ["&secret-fixture=secret-fixture", "unknown_parameter", "text:valid,category_was_predicted:valid,deny_category_prediction:valid,unknown"],
  ["&constructor=secret-fixture", "unknown_parameter", "text:valid,category_was_predicted:valid,deny_category_prediction:valid,unknown"],
  ["&__proto__=secret-fixture", "unknown_parameter", "text:valid,category_was_predicted:valid,deny_category_prediction:valid,unknown"],
  ["&%74ext=secret-fixture", "duplicate_parameter", "text:invalid,category_was_predicted:valid,deny_category_prediction:valid"],
  ["&__rr=1&abt_att=1", "incompatible_parameters", "text:valid,category_was_predicted:valid,deny_category_prediction:valid,__rr:valid,abt_att:valid"],
] as const) for (const snapshot of [false, true]) test(`Ozon безопасно объясняет отказ ${reason}, snapshot=${snapshot}, ${suffix}`, async () => {
  const landing = ozonCategoryLanding + suffix;
  const f = landingFixture(ozonCategorySearch, snapshot ? ozonCategorySearch : landing, landing);
  const result = await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: ozonCategorySearch, identity: undefined });
  expect(result.status).toBe("stopped");
  if (result.status !== "stopped") return;
  const values = result.evidence.map(item => item.value);
  expect(values).toContain(snapshot ? "guard:take_snapshot:snapshot_url_mismatch" : "guard:list_pages:first_url_rejected");
  expect(values).toContain("search:category_one");
  expect(values).toContain(reason);
  expect(values).toContain(profile);
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.wasEvaluated()).toBe(false);
  expect(f.calls.filter(call => call.name.endsWith("close_page"))).toEqual([]);
});
for (const [landing, reason, profile] of [
  [ozonCategoryLanding.replace("text=cable", "text=secret-fixture"), "text_changed", "text:invalid,category_was_predicted:valid,deny_category_prediction:valid"],
  [ozonCategoryLanding.replace("category_was_predicted=true&", ""), "required_flag", "text:valid,deny_category_prediction:valid"],
  ["https://www.ozon.ru/search/?page=1", "text_missing", "page:valid"],
  ["https://www.ozon.ru/search/?text=cable&page=2", "page_changed", "text:valid,page:invalid"],
] as const) test(`Ozon фиксирует ${reason} без значения назначения`, async () => {
  const f = landingFixture(ozonCategorySearch, landing);
  const result = await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: ozonCategorySearch, identity: undefined });
  expect(result.status).toBe("stopped");
  if (result.status !== "stopped") return;
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "ozon_reason", value: reason }));
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "ozon_parameters", value: profile }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.wasEvaluated()).toBe(false);
});
for (const lost of [false, true]) test(`Ozon не классифицирует чужое назначение или потерянную цель: ${lost}`, async () => {
  const f = landingFixture(ozonCategorySearch, "https://example.org/secret-fixture/?text=secret-fixture");
  if (lost) {
    const list = f.tool.mcp__chrome_devtools_list_pages;
    f.tool.mcp__chrome_devtools_list_pages = async args => {
      const result = await list(args) as { details: { structuredContent: { pages: unknown[] } } };
      result.details.structuredContent.pages = [];
      return result;
    };
  }
  const result = await readPreparedPage(f.tool, { ...pageRequest, operation: "search", url: ozonCategorySearch, identity: undefined });
  expect(result.status).toBe("stopped");
  if (result.status !== "stopped") return;
  expect(result.evidence.filter(item => item.field.startsWith("ozon_"))).toEqual([]);
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.wasEvaluated()).toBe(false);
});
for (const suffix of ["&secret-fixture=secret-fixture", "&seller=secret-fixture"]) test(`Ozon карточка не меняет продавца при отказе ${suffix}`, async () => {
  const initial = request.url + "?seller=s";
  const f = landingFixture(initial, initial + "&sh=abc" + suffix);
  const result = await readPreparedPage(f.tool, { ...pageRequest, url: initial, identity: undefined });
  expect(result.status).toBe("stopped");
  if (result.status !== "stopped") return;
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "ozon_route", value: "card:product" }));
  expect(result.evidence).toContainEqual(expect.objectContaining({ field: "ozon_reason", value: suffix.includes("seller") ? "duplicate_parameter" : "unknown_parameter" }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(f.wasEvaluated()).toBe(false);
});
for (const [name, initial, landing] of [
  ["вторая страница", ozonCategorySearch.replace("page=1", "page=2"), ozonCategoryLanding],
  ["нет страницы", ozonCategorySearch.replace("&page=1", ""), ozonCategoryLanding],
  ["другой текст", ozonCategorySearch, ozonCategoryLanding.replace("text=cable", "text=other")],
  ["нет текста", ozonCategorySearch, ozonCategoryLanding.replace("&text=cable", "")],
  ["нет category флага", ozonCategorySearch, ozonCategoryLanding.replace("category_was_predicted=true&", "")],
  ["нет deny флага", ozonCategorySearch, ozonCategoryLanding.replace("deny_category_prediction=true&", "")],
  ["другой category флаг", ozonCategorySearch, ozonCategoryLanding.replace("category_was_predicted=true", "category_was_predicted=false")],
  ["другой deny флаг", ozonCategorySearch, ozonCategoryLanding.replace("deny_category_prediction=true", "deny_category_prediction=1")],
  ["неизвестный параметр", ozonCategorySearch, ozonCategoryLanding + "&extra=1"],
  ["дубликат текста", ozonCategorySearch, ozonCategoryLanding + "&text=cable"],
  ["дубликат category флага", ozonCategorySearch, ozonCategoryLanding + "&category_was_predicted=true"],
  ["дубликат deny флага", ozonCategorySearch, ozonCategoryLanding + "&deny_category_prediction=true"],
  ["brand флаг", ozonCategorySearch, ozonCategoryLanding + "&brand_was_predicted=true"],
  ["brand параметр", ozonCategorySearch, ozonCategoryLanding + "&brand=123"],
  ["служебная пара", ozonCategorySearch, ozonCategoryLanding + "&__rr=1&abt_att=1"],
  ["один служебный параметр", ozonCategorySearch, ozonCategoryLanding + "&__rr=1"],
  ["параметр страницы", ozonCategorySearch, ozonCategoryLanding + "&page=1"],
  ["чужой origin", ozonCategorySearch, ozonCategoryLanding.replace("www.ozon.ru", "example.org")],
  ["hash", ozonCategorySearch, ozonCategoryLanding + "#other"],
  ["нет раздела", ozonCategorySearch, ozonCategoryLanding.replace("cables-123/", "")],
  ["нет конечного слеша", ozonCategorySearch, ozonCategoryLanding.replace("cables-123/", "cables-123")],
  ["два сегмента без brand флага", ozonCategorySearch, ozonCategoryLanding.replace("cables-123/", "cables-123/usb/")],
  ["кодированный разделитель", ozonCategorySearch, ozonCategoryLanding.replace("cables-123/", "cables%2F123/")],
  ["недопустимый символ", ozonCategorySearch, ozonCategoryLanding.replace("cables-123/", "cables.123/")],
] as const) test(`Ozon category arrival отвергает ${name} до чтения`, async () => {
  const { readPage } = await browser();
  const f = landingFixture(initial, landing);
  const result = await readPage(f.tool, { ...pageRequest, operation: "search", url: initial, identity: undefined });
  expect(result.status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
test("Ozon category arrival сохраняет исходный запрос и возвращает принятый адрес", async () => {
  const { readPage } = await browser();
  const f = landingFixture(ozonCategorySearch, ozonCategoryLanding);
  const create = f.tool.mcp__chrome_devtools_new_page;
  f.tool.mcp__chrome_devtools_new_page = async args => {
    expect(args.url).toBe(ozonCategorySearch);
    return create(args);
  };
  expect(await readPage(f.tool, { ...pageRequest, operation: "search", url: ozonCategorySearch, identity: undefined })).toMatchObject({ status: "ok", url: ozonCategoryLanding });
});
for (const change of ["url", "document"] as const) test(`Ozon category arrival запрещает подмену ${change} после привязки`, async () => {
  const { readPage } = await browser();
  const f = landingFixture(ozonCategorySearch, ozonCategoryLanding, ozonCategoryLanding, change === "url" ? ozonCategorySearch : ozonCategoryLanding);
  if (change === "document") {
    const snapshot = f.tool.mcp__chrome_devtools_take_snapshot;
    f.tool.mcp__chrome_devtools_take_snapshot = async args => {
      const result = await snapshot(args) as { details: { structuredContent: { snapshot: { id: string } } } };
      if (f.wasEvaluated()) result.details.structuredContent.snapshot.id = "replacement-document";
      return result;
    };
  }
  const result = await readPage(f.tool, { ...pageRequest, operation: "search", url: ozonCategorySearch, identity: undefined });
  expect(result.status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(true);
});
test("Ozon category arrival нельзя передать как новый запрос браузеру", async () => {
  const { readPage } = await browser();
  const f = landingFixture(ozonCategoryLanding, ozonCategoryLanding);
  expect((await readPage(f.tool, { ...pageRequest, operation: "search", url: ozonCategoryLanding, identity: undefined })).status).toBe("stopped");
  expect(f.calls).toEqual([]);
});
const dnsExactSearch = "https://www.dns-shop.ru/search/?q=Acme+C20&p=1";
const dnsExactLanding = "https://www.dns-shop.ru/product/12345678abcdd582/kabel-acme-c20/";
test("DNS exact arrival допускает полное обозначение только в первой выдаче и возвращает закреплённый URL", async () => {
  const { readPage } = await browser();
  const f = landingFixture(dnsExactSearch, dnsExactLanding);
  const result = await readPage(f.tool, { ...pageRequest, source: "dns", operation: "search", url: dnsExactSearch, exactModel: "Acme C20", identity: undefined });
  expect(result).toMatchObject({ status: "ok", url: dnsExactLanding });
  expect(f.wasEvaluated()).toBe(true);
  expect(f.calls.filter(call => call.name.endsWith("new_page"))).toHaveLength(1);
});
for (const [name, initial, landing, model] of [
  ["чужой origin", dnsExactSearch, dnsExactLanding.replace("www.dns-shop.ru", "example.org"), "Acme C20"],
  ["соседняя модель", dnsExactSearch, dnsExactLanding.replace("c20/", "c25/"), "Acme C20"],
  ["буквенный суффикс", dnsExactSearch, dnsExactLanding.replace("c20/", "c20x/"), "Acme C20"],
  ["цифровой суффикс", dnsExactSearch, dnsExactLanding.replace("c20/", "c200/"), "Acme C20"],
  ["разделённый суффикс", dnsExactSearch, dnsExactLanding.replace("c20/", "c20-2/"), "Acme C20"],
  ["нет производителя", dnsExactSearch, dnsExactLanding.replace("acme-", ""), "Acme C20"],
  ["чужой ID", dnsExactSearch, dnsExactLanding.replace("abcdd582", "abcdd58z"), "Acme C20"],
  ["ID без slug", dnsExactSearch, "https://www.dns-shop.ru/product/12345678abcdd582/", "Acme C20"],
  ["query карточки", dnsExactSearch, dnsExactLanding + "?q=Acme+C20", "Acme C20"],
  ["hash карточки", dnsExactSearch, dnsExactLanding + "#model", "Acme C20"],
  ["пустой query карточки", dnsExactSearch, dnsExactLanding + "?", "Acme C20"],
  ["пустой hash карточки", dnsExactSearch, dnsExactLanding + "#", "Acme C20"],
  ["другой q", dnsExactSearch.replace("C20", "C25"), dnsExactLanding, "Acme C20"],
  ["нет p", dnsExactSearch.replace("&p=1", ""), dnsExactLanding, "Acme C20"],
  ["дубликат q", dnsExactSearch + "&q=Acme+C20", dnsExactLanding, "Acme C20"],
  ["чужой параметр", dnsExactSearch + "&category=0123456789abcdef", dnsExactLanding, "Acme C20"],
  ["вторая страница", dnsExactSearch.replace("p=1", "p=2"), dnsExactLanding, "Acme C20"],
  ["обычный поиск", dnsExactSearch, dnsExactLanding, undefined],
] as const) test(`DNS exact arrival отвергает ${name} без evaluate и повтора`, async () => {
  const { readPage } = await browser();
  const f = landingFixture(initial, landing);
  expect((await readPage(f.tool, { ...pageRequest, source: "dns", operation: "search", url: initial, exactModel: model, identity: undefined })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
  expect(f.calls.filter(call => call.name.endsWith("new_page")).length).toBeLessThanOrEqual(1);
});
for (const snapshot of [dnsExactSearch, dnsExactLanding.replace("12345678", "22345678")]) test(`DNS pin первого наблюдения сверяется с корнем снимка ${snapshot}`, async () => {
  const { readPage } = await browser();
  const f = landingFixture(dnsExactSearch, dnsExactLanding, snapshot);
  expect((await readPage(f.tool, { ...pageRequest, source: "dns", operation: "search", url: dnsExactSearch, exactModel: "Acme C20", identity: undefined })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
for (const change of ["url", "document"] as const) test(`DNS accepted arrival не позволяет последующую подмену ${change}`, async () => {
  const { readPage } = await browser();
  const f = landingFixture(dnsExactSearch, dnsExactLanding, dnsExactLanding, change === "url" ? dnsExactLanding.replace("12345678", "22345678") : dnsExactLanding);
  if (change === "document") {
    const snapshot = f.tool.mcp__chrome_devtools_take_snapshot;
    f.tool.mcp__chrome_devtools_take_snapshot = async args => {
      const result = await snapshot(args) as { details: { structuredContent: { snapshot: { id: string } } } };
      if (f.wasEvaluated()) result.details.structuredContent.snapshot.id = "replacement-document";
      return result;
    };
  }
  expect((await readPage(f.tool, { ...pageRequest, source: "dns", operation: "search", url: dnsExactSearch, exactModel: "Acme C20", identity: undefined })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(true);
  expect(f.calls.filter(call => call.name.endsWith("evaluate_script"))).toHaveLength(1);
});
test("DNS pause сохраняет принятый адрес и документ без создания второй вкладки", async () => {
  const { readPage, resumePage } = await browser();
  const request = { ...pageRequest, source: "dns" as const, operation: "search" as const, url: dnsExactSearch, exactModel: "Acme C20", identity: undefined };
  const paused = await readPage(landingFixture(dnsExactSearch, dnsExactLanding, dnsExactLanding, dnsExactLanding, "captcha").tool, request);
  expect(paused.status).toBe("paused");
  if (paused.status !== "paused") return;
  const same = landingFixture(dnsExactSearch, dnsExactLanding, dnsExactLanding, dnsExactLanding, undefined, true);
  expect(await resumePage(same.tool, paused.paused)).toMatchObject({ status: "ok", url: dnsExactLanding });
  expect(same.calls.filter(call => call.name.endsWith("new_page"))).toEqual([]);
  const changed = landingFixture(dnsExactSearch, dnsExactSearch, dnsExactSearch, dnsExactSearch, undefined, true);
  expect((await resumePage(changed.tool, paused.paused)).status).toBe("stopped");
  expect(changed.wasEvaluated()).toBe(false);
});

for (const freezeEarly of [false, true]) test(`канонизация разрешена только до первого snapshot: ${freezeEarly}`, async () => {
  const { readPage } = await browser();
  const initial = "https://www.ozon.ru/search/?text=cable&page=1";
  const landing = "https://www.ozon.ru/search/?from_global=true&text=cable";
  const f = landingFixture(initial, landing, freezeEarly ? initial : landing);
  let snapped = false;
  const snapshot = f.tool.mcp__chrome_devtools_take_snapshot;
  const list = f.tool.mcp__chrome_devtools_list_pages;
  f.tool.mcp__chrome_devtools_take_snapshot = async args => { const result = await snapshot(args); snapped = true; return result; };
  f.tool.mcp__chrome_devtools_list_pages = async args => {
    const result = await list(args) as { details: { structuredContent: { pages: { url: string }[] } } };
    if (!snapped) for (const page of result.details.structuredContent.pages) page.url = initial;
    return result;
  };
  expect((await readPage(f.tool, { ...pageRequest, operation: "search", url: initial, identity: undefined })).status).toBe(freezeEarly ? "stopped" : "ok");
  expect(f.wasEvaluated()).toBe(!freezeEarly);
});
for (const [source, operation, initial, landing] of arrivals) test(`первое подтверждённое прибытие ${landing}`, async () => {
  const { readPage } = await browser();
  const f = landingFixture(initial, landing);
  expect((await readPage(f.tool, { ...pageRequest, source, operation, url: initial, identity: undefined })).status).toBe("ok");
  expect(f.wasEvaluated()).toBe(true);
});
for (const [source, operation, initial, landing] of arrivals) test(`первое прибытие не разрешает подмену ${landing}`, async () => {
  const { readPage } = await browser();
  const bad = landing.replace(/cable(?=&|$)/, "other").replace("sku=456", "sku=999").replace("cable-123/", "cable-124/");
  const f = landingFixture(initial, bad);
  expect((await readPage(f.tool, { ...pageRequest, source, operation, url: initial, identity: undefined })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
test("snapshot другого URL блокирует evaluate даже на том же origin", async () => {
  const { readPage } = await browser();
  const f = landingFixture(request.url, request.url, "https://www.ozon.ru/product/cable-999/");
  expect((await readPage(f.tool, { ...pageRequest, identity: undefined })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
for (const landing of [
  "https://www.ozon.ru/search/?from_global=true&text=cable",
  "https://www.ozon.ru/search/?__rr=1&from_global=true&text=cable",
  ozonCategoryLanding,
]) test(`принятый href заморожен после evaluate и через pause ${landing}`, async () => {
  const { readPage, resumePage } = await browser();
  const initial = "https://www.ozon.ru/search/?text=cable&page=1";
  const paused = await readPage(landingFixture(initial, landing, landing, landing, "captcha").tool, { ...pageRequest, url: initial, operation: "search", identity: undefined });
  expect(paused.status).toBe("paused");
  if (paused.status !== "paused") return;
  const same = landingFixture(initial, landing, landing, landing, undefined, true);
  expect((await resumePage(same.tool, paused.paused)).status).toBe("ok");
  const f = landingFixture(initial, initial, initial, initial, undefined, true);
  const resumed = await resumePage(f.tool, paused.paused);
  expect(resumed.status).toBe("stopped");
  if (resumed.status === "stopped") {
    expect(resumed.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: "guard:list_pages:href_changed" }));
    expect(resumed.evidence.filter(item => item.field.startsWith("ozon_"))).toEqual([]);
  }
  expect(f.wasEvaluated()).toBe(false);
  expect(f.calls.filter(call => call.name.endsWith("new_page") || call.name.endsWith("close_page"))).toEqual([]);
  const drift = landingFixture(initial, landing, landing, initial);
  expect((await readPage(drift.tool, { ...pageRequest, url: initial, operation: "search", identity: undefined })).status).toBe("stopped");
});
for (const search of [
  "__rr=2&from_global=true&text=cable",
  "__rr=1&from_global=false&text=cable",
  "__rr=1&from_global=true",
  "__rr=1&from_global=true&text=other",
  "__rr=1&from_global=true&text=cable&text=cable",
  "__rr=1&from_global=true&text=cable&from_global=true",
  "__rr=1&from_global=true&text=cable&extra=1",
  "__rr=1&from_global=true&text=cable&page=1",
  "__rr=1&from_global=true&text=cable&abt_att=1",
]) test(`Ozon отвергает ненаблюдаемый from_global arrival ${search}`, async () => {
  const { readPage } = await browser();
  const initial = "https://www.ozon.ru/search/?text=cable&page=1";
  const f = landingFixture(initial, "https://www.ozon.ru/search/?" + search);
  expect(await readPage(f.tool, { ...pageRequest, url: initial, operation: "search", identity: undefined })).toMatchObject({ status: "stopped", reason: "uncertain_outcome" });
  expect(f.wasEvaluated()).toBe(false);
});
test("Ozon from_global arrival не заменяет запрошенную вторую страницу", async () => {
  const { readPage } = await browser();
  const initial = "https://www.ozon.ru/search/?text=cable&page=2";
  const f = landingFixture(initial, "https://www.ozon.ru/search/?__rr=1&from_global=true&text=cable");
  expect((await readPage(f.tool, { ...pageRequest, url: initial, operation: "search", identity: undefined })).status).toBe("stopped");
  expect(f.wasEvaluated()).toBe(false);
});
test("Composer допускает только сигнал точного 307 без чтения Location", async () => {
  const { readPublic } = await http();
  const url = "https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=%2Fsearch%2F%3Ftext%3Dcable%26page%3D1";
  for (const [location, status, reason] of [
    [url + "&__rr=1", 307, "composer_render_required"],
    [url + "&__rr=1", 302, "redirect"],
    [url + "&__rr=1&__rr=1", 307, "redirect"],
    [url.replace("cable", "other") + "&__rr=1", 307, "redirect"],
    [url.replace("www.ozon.ru", "example.org") + "&__rr=1", 307, "redirect"],
  ] as const) {
    const calls = respond(() => new Response(null, { status, headers: { location } }));
    expect(await readPublic({ source: "ozon", operation: "search", url })).toEqual({ status: "blocked", reason });
    expect(calls()).toBe(1);
  }
});
