import { afterEach, expect, test } from "bun:test";
import type { Listing, PageIdentity, PageRead, PublicRead, Tool } from "../src/types.ts";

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
  if (location.origin !== "https://www.ozon.ru") return { origin: location.origin, status: "origin_changed" };
  const status = document.querySelector("[data-captcha]") ? "captcha" : "ok";
  const data = { source: "ozon", status: "empty", offers: [], page: 1, hasNextPage: false, checkedAt: "2027-01-01T00:00:00Z", reasons: [], evidence: [] };
  if (location.origin !== "https://www.ozon.ru") return { origin: location.origin, status: "origin_changed" };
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
    expect(await resumePage(native({ replaced: true }).tool, result.paused)).toEqual({ status: "stopped", reason: "target_lost", evidence: [] });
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
  expect(await readPage(fixture.tool, { ...pageRequest, identity: undefined })).toEqual({ status: "stopped", reason: "ownership_lost", evidence: [] });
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
    "https://market.yandex.ru/card/kabel-usb4/123456789?sku=111&uniqueId=222&wareId=abc_123&offerid=xyz-456&nid=333",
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
