import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Query, Tool } from "../src/types.ts";
import { runShopping, resumeShopping, prepareShopping } from "../src/runtime.ts";
let savedFetch: typeof fetch;
let unexpectedReads = 0;
beforeEach(() => {
  savedFetch = globalThis.fetch;
  unexpectedReads = 0;
  globalThis.fetch = (async () => {
    unexpectedReads++;
    throw new Error("Неожиданное HTTP-чтение запрещено офлайн-границей");
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = savedFetch;
  expect(unexpectedReads, "Неожиданное чтение не должно маскироваться ошибкой сети").toBe(0);
});
const query: Query = { text: "кабель", city: "Москва", requirements: [] };
const direct: Query = { url: "https://www.ozon.ru/product/cable-123/", city: "Москва", requirements: [], variantRequirements: { lengthMm: { min: 200, max: 250 }, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"], certification: "usb_if" } };
const syrup: Query = { text: "сироп Barline Ваниль 375 мл", city: "Москва", sources: ["ozon"], selection: { kind: "product", models: ["Barline Ваниль"] }, requirements: [{ field: "Вкус", value: "Ваниль" }, { field: "Объем, мл", value: "375" }], alternatives: { kind: "descriptive", brand: "Barline", category: "сироп", exactText: "сироп Barline Ваниль 375 мл", widerText: "сироп Ваниль", pack: { field: "Объем, мл", value: 375, unit: "ml" }, allowPack: true, allowBrand: true } };
test("согласованное описание допускает штатное чтение", async () => {
  const b = boundary();
  const requests: string[] = [];
  expect((await withPublic(() => runShopping(b.tool, syrup), 0, false, { requests })).state).toBe("complete");
  expect(requests).toHaveLength(2);
});
test("неверное описание не инициирует чтений", async () => {
  const b = boundary();
  for (const patch of [{ widerText: "https://example.org/" }, { widerText: "сироп Ваниль -Barline" }, { allowBrand: false, allowPack: false }, { pack: { field: "Объем, мл", value: 0, unit: "ml" } }, { brand: " " }, { extra: true }])
    expect((await runShopping(b.tool, { ...syrup, alternatives: { ...syrup.alternatives!, ...patch } } as Query)).state).toBe("stopped");
  expect(b.events).toEqual([]);
});
test("конфликт длины расширенного запроса останавливает запуск до чтений", async () => {
  const b = boundary();
  const q: Query = { text: "кабель Acme AX100", city: "Москва", sources: ["ozon"], selection: { kind: "product", models: ["Acme AX100"] }, requirements: [], variantRequirements: { lengthMm: { min: 200, max: 250 } }, alternatives: { kind: "coded", brand: "Acme", category: "кабель", exactText: "кабель Acme AX100", widerText: "кабель Example BX200 50 см", allowPack: false, allowBrand: true, replacementModel: "Example BX200" } };
  expect((await runShopping(b.tool, q)).state).toBe("stopped");
  expect(b.events).toEqual([]);
});
type DnsDocument = { querySelector: (selector: string) => unknown; querySelectorAll: (selector: string) => unknown[] };
type BrowserFixture = { tool: Tool; events: string[]; pages: Map<number, string>; clear: () => void };
type DnsPayload = { productId: string; guid: string; offer: { url: string; title: string; productId: string; guid: string; model: string | null; sku: string | null; city: string } };
function dnsDocument(options: { title?: string; model?: string; city?: string; sku?: string | null; guid?: string; properties?: string[][] } = {}): DnsDocument {
  const guid = options.guid ?? "12345678-abcd-1234-9876-0000000d5820";
  const cityId = "11111111-2222-3333-4444-555555555555";
  const node = (value: string) => ({ textContent: value, nodeType: 1, childNodes: [{ nodeType: 3, textContent: value }], matches: () => false, closest: () => null });
  const specs = (options.properties ?? [["Вариант", "20 cm"], ["Артикул производителя", options.model ?? "C20"], ["Модель", options.model ?? "C20"], ["Производитель", "Acme"], ["Длина", "20 cm"], ["Стандарт USB", "USB4"], ["Скорость передачи данных", "40 Gbps"], ["Разъем 1", "USB-C штекер"], ["Разъем 2", "USB-C штекер"]]).map(([field, value]) => ({ closest: () => null, querySelector: (selector: string) => node(selector.includes("spec-title") ? field : value) }));
  const stock = node(JSON.stringify({ productId: guid, cityId, shops: [{ id: "a", title: "Магазин A", cityId, showcases: [{ productId: guid, count: 1 }] }], avail: { products: [{ productId: guid, branches: [{ branchId: "a", maxCount: 1, when: "now" }] }] }, data: { groups: [{ points: [{ label: "Неделя 1", priceNum: 900 }] }] } }));
  const root = {
    closest: () => null,
    getAttribute: () => guid,
    querySelectorAll: (selector: string): unknown[] => {
      if (selector.includes("spec")) return specs;
      if (selector.startsWith("script")) return [stock];
      if (selector.includes("title")) return [node(options.title ?? "Кабель C20")];
      if (selector.includes("code")) return options.sku === null ? [] : [node(`Код товара: ${options.sku ?? "1234567"}`)];
      if (selector.includes("price")) return [node("1000 ₽")];
      if (selector === ".available") return [node("В наличии")];
      if (selector === "button.buy-btn") return [{ ...node("Купить"), getClientRects: () => [{ width: 100, height: 20 }] }];
      return [];
    },
  };
  return {
    querySelector: (selector: string) => selector === '[data-city-name]' ? { getAttribute: (name: string) => name === "data-city-id" ? cityId : options.city ?? "Москва" } : null,
    querySelectorAll: (selector: string) => selector === '[data-product-card]' ? [root] : [],
  };
}
type SearchFixture = { items: { sku: string; title: string; seller?: string }[]; next?: boolean; mode?: "render" | "blocked" };
type SearchPages = (text: string, page: number) => SearchFixture;
function searchWidgets(fixture: SearchFixture, text: string, page = 1) {
  return { "tileGridDesktop-1": { items: fixture.items.map(item => ({ sku: item.sku, sellerId: item.seller ?? "s", action: { link: `/product/cable-${item.sku}/` }, mainState: [{ type: "textAtom", textAtom: { text: item.title } }] })) }, "megaPaginator-1": { nextPage: fixture.next ? `/search/?text=${encodeURIComponent(text)}&page=${page + 1}` : null } };
}
function boundary(options: { marketTitle?: string; captcha?: boolean; city?: string; seller?: string | null; dnsCard?: boolean; dnsPage?: (location: URL) => DnsDocument; pauseCard?: string; sku?: string; skuFromUrl?: boolean; unrecognizedCards?: readonly string[]; omit?: readonly string[]; speed?: string; jsonChallenge?: string; color?: boolean; cards?: Record<string, { title: string; model?: string; seller?: string; city?: string; properties?: string[][] }>; search?: SearchPages; landing?: (url: URL) => string } = {}) {
  const events: string[] = [];
  const pages = new Map<number, string>();
  let id = 0;
  let captcha = options.captcha ?? false;
  const names = ["get_server_version", "list_pages", "new_page", "take_snapshot", "evaluate_script", "close_page"];
  const grants = names.map(name => `mcp__chrome_devtools_${name}`);
  const tool: Tool = Object.fromEntries(names.map(name => [`mcp__chrome_devtools_${name}`, async (args: Record<string, unknown>) => {
    events.push(name);
    const data: Record<string, unknown> = { agentBrowser: { generation: "g", structured: true, background: true, tools: grants } };
    let rawContent: unknown;
    if (name === "get_server_version") Object.assign(data, { upstreamVersion: "1.0.0", pluginVersion: "1.0.0-y.aaaaaaa", sourceCommit: "a".repeat(40), buildKind: "release" });
    if (name === "list_pages") {
      expect(args.ownership).toBe("mine");
      data.pages = [...pages].map(([id, url]) => ({ id, url, targetId: `t${id}`, ownership: { state: "self" } }));
    }
    if (name === "new_page") { pages.set(++id, options.landing?.(new URL(String(args.url))) ?? String(args.url)); data.createdPage = { id, targetId: `t${id}` }; events.push(String(args.url)); }
    if (name === "take_snapshot") data.snapshot = { role: "RootWebArea", id: "doc", url: pages.get(Number(args.pageId)) };
    if (name === "close_page") pages.delete(Number(args.pageId));
    if (name === "evaluate_script") {
      expect(args.dialogAction).toBe("dismiss");
      expect(args.args).toBeUndefined();
      expect(args.sourcePath).toBeUndefined();
      const location = new URL(pages.get(Number(args.pageId))!);
      const sku = options.sku ?? (options.skuFromUrl ? location.pathname.match(/(\d+)\/$/)?.[1] : "123");
      const card = options.cards?.[sku ?? ""];
      const model = card?.model ?? "C20";
      const properties = (card?.properties ?? [["Цвет товара", options.color ? "Чёрный" : "Белый"], ["Модель", model], ["Производитель", "Acme"], ["Артикул производителя", model], ["Длина", "20 cm"], ["Стандарт USB", "USB4"], ["Скорость передачи данных", options.speed ?? "40 Gbps"], ["Разъем 1", "USB-C штекер"], ["Разъем 2", "USB-C штекер"]]).filter(([name]) => !options.omit?.includes(name)).map(([name, value]) => ({ name, values: [value] }));
      const searchPage = Number(location.searchParams.get("page") ?? "1");
      const widgetStates = (location.pathname === "/search/" || location.pathname.startsWith("/category/")) && options.search ? searchWidgets(options.search(location.searchParams.get("text") ?? "", searchPage), location.searchParams.get("text") ?? "", searchPage) : {
        "webProductHeading-1": { sku, title: card?.title ?? "Acme C20", seller: options.seller === null ? {} : { sellerId: card?.seller ?? options.seller ?? "s" } },
        "webSale-1": { offer: { offerId: "o", isAvailable: true }, cellTrackingInfo: { product: { sku } } },
        "webPrice-1": { price: "1000 ₽", isAvailable: true },
        "webShortCharacteristics-1": { characteristics: properties },
      };
      let document: unknown = {
        querySelector: (selector: string) => {
          if ((captcha || location.href === options.pauseCard) && selector.includes("captcha")) return {};
          if (selector === '[data-role="items-count"]') return { textContent: "Ничего не найдено", closest: () => null };
          return null;
        },
        querySelectorAll: (selector: string) => {
          if ((captcha || location.href === options.pauseCard) && selector.includes("captcha")) return [{ matches: () => false, closest: () => null, getClientRects: () => [{ width: 100, height: 20 }], querySelectorAll: () => [], parentElement: null }];
          if (selector.split(",").some(part => part.trim() === '[data-role="items-count"]')) return [{ textContent: "Ничего не найдено", closest: () => null, matches: (selector: string) => selector === '[data-role="items-count"]' }];
          if (selector === 'script[type="application/json"]') return [{ textContent: JSON.stringify({ widgetStates: options.unrecognizedCards?.includes(location.href) ? {} : widgetStates, error: options.jsonChallenge, location: { current: { city: card?.city ?? options.city ?? "Москва" } } }) }];
          if (selector.includes("webAddToCart")) return [{ innerText: "В корзину", getClientRects: () => [{}], closest: () => null, parentElement: null }];
          return [];
        },
      };
      if (options.marketTitle && location.origin === "https://market.yandex.ru") document = marketDocument(options.marketTitle, location.href);
      else if (options.dnsCard && location.origin === "https://www.dns-shop.ru") document = options.dnsPage?.(location) ?? dnsDocument();
      const fetch = async () => new Response(JSON.stringify([{ name: "Acme C20 cable 20 cm", device_tid: "42", device_company_view_field: "Acme", global_pass_date: "2026-12-01", field_usb_model_part_number: "C20", speed: "40 Gbps", Device_Features: "USB4", device_marketing_info: "Length 20 cm" }]));
      const DOMParser = class { parseFromString(value: string) { return { body: { textContent: value } }; } };
      const payload = await Function("document", "location", "window", "fetch", "DOMParser", "getComputedStyle", `return (${args.function})()`)(document, location, { getComputedStyle: () => ({}) }, fetch, DOMParser, () => ({}));
      rawContent = [{ type: "text", text: "Script ran on page and returned:\n```json\n" + JSON.stringify(payload) + "\n```" }];
    }
    return { details: { structuredContent: data, rawContent } };
  }]));
  return { tool, events, pages, clear: () => { captcha = false; options.pauseCard = undefined; } };
}
// Граница меняет снимок каждой фазы, сохраняя настоящий адаптер и извлечение
function preparedBoundary(cold = true, captcha = false) {
  const b = boundary({ captcha });
  let versions = 0;
  let generation = "g";
  let change: (data: Record<string, any>, name: string, phase: number) => void = () => {};
  for (const [key, original] of Object.entries(b.tool)) b.tool[key] = async args => {
    const name = key.replace("mcp__chrome_devtools_", "");
    if (name === "get_server_version") versions++;
    const result = await original(args) as { details: { structuredContent: Record<string, any> } };
    const data = result.details.structuredContent;
    data.agentBrowser.generation = generation;
    if (name === "get_server_version") Object.assign(data, { upstreamVersion: "1.17.0", pluginVersion: "1.17.0-y.aaaaaaa" });
    if (cold && versions === 1) data.agentBrowser.tools = ["mcp__chrome_devtools_get_server_version"];
    change(data, name, versions);
    return result;
  };
  return { ...b, generation: (value: string) => { generation = value; }, change: (fn: typeof change) => { change = fn; } };
}
const preparedDirect: Query = { url: "https://www.ozon.ru/product/cable-123/", city: "Москва", requirements: [] };
for (const cold of [true, false]) test(`подготовка ${cold ? "холодная" : "тёплая"} использует свежий tool и только версию до run`, async () => {
  const b = preparedBoundary(cold);
  const prepared = await prepareShopping(b.tool);
  expect(prepared.status).toBe("prepared");
  expect(b.events).toEqual(["get_server_version"]);
  if (prepared.status !== "prepared") return;
  const current = { ...b.tool };
  for (const key of Object.keys(b.tool)) b.tool[key] = async () => { throw new Error("Первый tool больше не доступен"); };
  const result = await prepared.run(current, preparedDirect);
  expect("state" in result && result.state).toBe("complete");
  expect("comparison" in result && result.comparison.available[0]?.offer.sku).toBe("123");
  expect(b.events.slice(0, 3)).toEqual(["get_server_version", "get_server_version", "list_pages"]);
});
for (const phase of [1, 2]) for (const kind of ["denied", "cancelled", "grants", "missing_grant", "release", "reconnect", "generation", "malformed", "exception", "abort", "function", "background", "mine", "pages"] as const) {
  if (phase === 1 && ["generation", "function", "background", "mine", "pages"].includes(kind)) continue;
  test(`подготовленный запуск останавливается: фаза ${phase}, ${kind}`, async () => {
    const b = preparedBoundary();
    b.change((data, name, current) => {
      if (current !== phase) return;
      if (name === "get_server_version") {
        if (kind === "denied") { data.errorCode = "PERMISSION_DENIED"; data.agentBrowser.tools = []; }
        if (kind === "cancelled") data.errorCode = "CANCELLED";
        if (kind === "grants") data.agentBrowser.tools = [42, "secret-fixture"];
        if (kind === "missing_grant") data.agentBrowser.tools = phase === 2 ? data.agentBrowser.tools.filter((name: string) => !name.endsWith("evaluate_script")) : [];
        if (kind === "release") { data.upstreamVersion = "1.18.0"; data.pluginVersion = "1.18.0-y.aaaaaaa"; }
        if (kind === "reconnect") data.reconnected = true;
        if (kind === "generation") data.agentBrowser.generation = "secret-fixture";
        if (kind === "malformed") data.agentBrowser = null;
        if (kind === "exception") throw new Error("secret-fixture");
        if (kind === "abort") throw new DOMException("secret-fixture", "AbortError");
        if (kind === "background") data.agentBrowser.background = false;
      }
      if (name === "list_pages" && kind === "mine") data.errorCode = "PERMISSION_DENIED";
      if (name === "list_pages" && kind === "pages") data.pages = null;
      data.message = "secret-fixture";
    });
    const prepared = await prepareShopping(b.tool);
    let result = prepared;
    if (phase === 2) {
      expect(prepared.status).toBe("prepared");
      if (prepared.status !== "prepared") return;
      const current = { ...b.tool };
      if (kind === "function") delete current.mcp__chrome_devtools_evaluate_script;
      result = await prepared.run(current, preparedDirect) as typeof result;
    }
    expect(result.status).toBe("stopped");
    if (phase === 2 && (kind === "function" || kind === "missing_grant")) {
      expect("diagnostics" in result && result.diagnostics).toContainEqual({ field: "browser_diagnostic", value: `guard:get_server_version:${kind === "function" ? "missing_function" : "missing_grant"}` });
      const requirement = "diagnostics" in result && result.diagnostics.find(item => item.field === "browser_requirement");
      expect(requirement).toMatchObject({ field: "browser_requirement", value: expect.stringMatching(/^evaluate_script: /) });
      expect(requirement && Object.keys(requirement).sort()).toEqual(["field", "value"]);
      expect(JSON.stringify(result)).not.toContain("https://");
      expect(b.events).toEqual(["get_server_version", "get_server_version"]);
    }
    if (kind === "denied" || kind === "mine") expect("reason" in result && result.reason).toBe("denied");
    if (kind === "cancelled" || kind === "abort") expect("reason" in result && result.reason).toBe("cancelled");
    expect(JSON.stringify(result)).not.toContain("secret-fixture");
    expect(b.events).not.toContain("new_page");
  });
}
for (const captcha of [false, true]) test(`подготовка одноразовая при конкурентном повторе и паузе=${captcha}`, async () => {
  const b = preparedBoundary(true, captcha);
  const p = await prepareShopping(b.tool);
  if (p.status !== "prepared") throw new Error("Нет подготовки");
  const first = p.run(b.tool, preparedDirect);
  expect(await p.run(b.tool, preparedDirect)).toMatchObject({ status: "stopped", diagnostics: [{ field: "browser_diagnostic", value: "guard:none:preparation_used" }] });
  const result = await first;
  expect("state" in result && result.state).toBe(captcha ? "paused" : "complete");
  const before = [...b.events];
  expect(await p.run(b.tool, preparedDirect)).toMatchObject({ status: "stopped" });
  expect(b.events).toEqual(before);
  if (captcha) { b.clear(); expect((await resumeShopping(b.tool, "continue"))?.state).toBe("complete"); }
  expect(b.events.filter(name => name === "new_page")).toHaveLength(1);
});
test("привязка поколения сохраняется между mine и браузером после HTTP", async () => {
  const b = preparedBoundary();
  const p = await prepareShopping(b.tool);
  if (p.status !== "prepared") throw new Error("Нет подготовки");
  globalThis.fetch = (async () => {
    expect(b.events.slice(0, 3)).toEqual(["get_server_version", "get_server_version", "list_pages"]);
    b.generation("changed");
    return new Response("{}");
  }) as typeof fetch;
  const result = await p.run(b.tool, { ...query, sources: ["ozon"] });
  expect("stop" in result && result.stop?.reason).toBe("generation_changed");
  expect("stop" in result && result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: "guard:get_server_version:generation_changed" }));
  expect(b.events).not.toContain("new_page");
});
for (const city of ["", "Москва"]) test(`проверка запроса до новой версии, город=${city}`, async () => {
  const b = preparedBoundary();
  const p = await prepareShopping(b.tool);
  if (p.status !== "prepared") throw new Error("Нет подготовки");
  const result = await p.run(b.tool, city ? { ...query, city, token: "secret-fixture" } as Query : { ...query, city });
  expect(b.events).toEqual(["get_server_version"]);
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
});
for (const pages of [undefined, []]) test(`подготовленный mine принимает пустой ответ pages=${String(pages)}`, async () => {
  const b = preparedBoundary();
  b.change((data, name, phase) => { if (phase === 2 && name === "list_pages") data.pages = pages; });
  const p = await prepareShopping(b.tool);
  if (p.status !== "prepared") throw new Error("Нет подготовки");
  const result = await withPublic(() => p.run(b.tool, { ...query, sources: ["ozon"] }));
  expect("state" in result && result.state).toBe("complete");
  expect("coverage" in result && result.coverage[0]?.status).toBe("empty");
  expect(b.events).toEqual(["get_server_version", "get_server_version", "list_pages"]);
});
for (const field of ["upstreamVersion", "pluginVersion", "sourceCommit", "buildKind"] as const) test(`подготовка не наследует изменённое поле выпуска ${field}`, async () => {
  const b = preparedBoundary();
  const p = await prepareShopping(b.tool);
  if (p.status !== "prepared") throw new Error("Нет подготовки");
  b.change((data, name) => {
    if (name !== "get_server_version") return;
    if (field === "upstreamVersion") Object.assign(data, { upstreamVersion: "1.17.1", pluginVersion: "1.17.1-y.aaaaaaa" });
    if (field === "pluginVersion") data.pluginVersion = "1.17.0-y.bbbbbbb";
    if (field === "sourceCommit") Object.assign(data, { sourceCommit: "b".repeat(40), pluginVersion: "1.17.0-y.bbbbbbb" });
    if (field === "buildKind") data.buildKind = "development";
  });
  expect(await p.run(b.tool, preparedDirect)).toMatchObject({ status: "stopped", reason: "unsupported" });
  expect(b.events).toEqual(["get_server_version", "get_server_version"]);
});
for (const change of ["release", "generation", "grant"] as const) test(`пауза сохраняет привязку и свежие проверки: ${change}`, async () => {
  const b = preparedBoundary(true, true);
  const p = await prepareShopping(b.tool);
  if (p.status !== "prepared") throw new Error("Нет подготовки");
  expect(await p.run(b.tool, preparedDirect)).toMatchObject({ state: "paused" });
  b.clear();
  const before = b.events.filter(name => name === "evaluate_script").length;
  if (change === "generation") b.generation("changed");
  b.change((data, name) => {
    if (name !== "get_server_version") return;
    if (change === "release") Object.assign(data, { upstreamVersion: "1.17.1", pluginVersion: "1.17.1-y.aaaaaaa" });
    if (change === "grant") data.agentBrowser.tools = [];
  });
  const result = await resumeShopping(b.tool, "continue");
  expect(result?.state).toBe("stopped");
  let expectedReason = "unsupported";
  if (change === "generation") expectedReason = "generation_changed";
  if (change === "grant") expectedReason = "permission_lost";
  expect(result?.stop?.reason).toBe(expectedReason);
  expect(result?.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic" }));
  expect(b.events.filter(name => name === "evaluate_script")).toHaveLength(before);
  expect(b.events.filter(name => name === "new_page")).toHaveLength(1);
  expect(b.pages.size).toBe(1);
});
test("подготовленный run сохраняет защиту уже активного прохода до нового I/O", async () => {
  const b = preparedBoundary(true, true);
  const p = await prepareShopping(b.tool);
  if (p.status !== "prepared") throw new Error("Нет подготовки");
  expect((await runShopping(b.tool, preparedDirect)).state).toBe("paused");
  const before = [...b.events];
  expect(await p.run(b.tool, preparedDirect)).toMatchObject({ state: "paused" });
  expect(b.events).toEqual(before);
  await resumeShopping(b.tool, "cancel");
});
test("смена выпуска во время HTTP сохраняет ShoppingResult evidence до создания вкладки", async () => {
  const b = preparedBoundary();
  const p = await prepareShopping(b.tool);
  if (p.status !== "prepared") throw new Error("Нет подготовки");
  globalThis.fetch = (async () => {
    b.change((data, name) => { if (name === "get_server_version") Object.assign(data, { upstreamVersion: "1.17.1", pluginVersion: "1.17.1-y.aaaaaaa" }); });
    return new Response("{}");
  }) as typeof fetch;
  const result = await p.run(b.tool, { ...query, sources: ["ozon"] });
  expect("stop" in result && result.stop?.reason).toBe("unsupported");
  expect("stop" in result && result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: "guard:get_server_version:release_changed" }));
  expect(b.events).not.toContain("new_page");
});
test("подготовка без функции версии останавливается без вызовов", async () => {
  const b = preparedBoundary();
  delete b.tool.mcp__chrome_devtools_get_server_version;
  const result = await prepareShopping(b.tool);
  expect(result).toMatchObject({ status: "stopped", reason: "unsupported" });
  expect("diagnostics" in result && result.diagnostics).toContainEqual({ field: "browser_diagnostic", value: "guard:none:missing_function" });
  expect("diagnostics" in result && result.diagnostics).toContainEqual({ field: "browser_requirement", value: expect.stringMatching(/^get_server_version: /) });
  expect(b.events).toEqual([]);
});
const dnsLanding = "https://www.dns-shop.ru/product/12345678abcdd582/kabel-acme-c20/";
const dnsExact: Query = { text: "кабель", city: "Москва", sources: ["dns"], requirements: [{ field: "sku", value: "1234567" }], selection: { kind: "product", models: ["Acme C20"] } };
function dnsLandingBoundary(options: { arrive?: (url: URL) => string; document?: (location: URL) => DnsDocument } = {}) {
  const b = boundary({ dnsCard: true, dnsPage: options.document ?? (() => dnsDocument({ title: "Кабель Acme C20" })) });
  const create = b.tool.mcp__chrome_devtools_new_page;
  b.tool.mcp__chrome_devtools_new_page = async args => {
    const result = await create(args) as { details: { structuredContent: { createdPage: { id: number } } } };
    const requested = new URL(String(args.url));
    b.pages.set(result.details.structuredContent.createdPage.id, options.arrive?.(requested) ?? dnsLanding);
    return result;
  };
  return b;
}
function changeDnsPayload(b: BrowserFixture, change: (data: DnsPayload) => void) {
  const evaluate = b.tool.mcp__chrome_devtools_evaluate_script;
  b.tool.mcp__chrome_devtools_evaluate_script = async args => {
    const result = await evaluate(args) as { details: { rawContent: { type: string; text: string }[] } };
    const text = result.details.rawContent[0].text;
    const payload = JSON.parse(text.slice(text.indexOf("\n", text.indexOf("```json")) + 1, text.lastIndexOf("\n```")));
    change(payload.data);
    result.details.rawContent[0].text = "Script ran on page and returned:\n```json\n" + JSON.stringify(payload) + "\n```";
    return result;
  };
}
function dnsListingDocument(items: { id: string; sku: string; title: string }[]): DnsDocument {
  const node = (text: string) => ({ nodeType: 1, childNodes: [{ nodeType: 3, textContent: text }], matches: () => false, closest: () => null });
  const root = {
    closest: () => null,
    querySelectorAll: () => items.map(item => ({
      parentElement: null,
      getAttribute: (name: string) => name === "data-code" ? item.sku : `${item.id.slice(0, 8)}-${item.id.slice(8, 12)}-1234-9876-0000000${item.id.slice(12)}0`,
      querySelector: (selector: string) => selector === "a.catalog-product__name" ? { ...node(item.title), getAttribute: () => `/product/${item.id}/kabel-acme-c25/` } : node("1000 ₽"),
    })),
  };
  return {
    querySelector: (selector: string) => selector === '[data-city-name]' ? { getAttribute: () => "Москва" } : null,
    querySelectorAll: (selector: string) => {
      if (!items.length && selector.includes('[data-role="items-count"]')) return [{ textContent: "Ничего не найдено", closest: () => null, matches: () => false }];
      return selector === ".catalog-products" ? [root] : [];
    },
  };
}
test("точный поиск DNS использует уже открытую карточку один раз и проходит настоящий verify", async () => {
  const b = dnsLandingBoundary();
  const result = await runShopping(b.tool, dnsExact);
  expect(result.state).toBe("complete");
  expect(result.coverage[0]).toMatchObject({ pages: 1, candidates: 1, checkedCards: 1 });
  expect(result.comparison.available.map(item => [item.offer.url, item.offer.sku])).toEqual([[dnsLanding, "1234567"]]);
  expect(b.events.filter(event => event === "new_page")).toHaveLength(1);
  expect(b.events.filter(event => event === "evaluate_script")).toHaveLength(1);
  expect(b.pages.size).toBe(0);
  const mismatched = await runShopping(dnsLandingBoundary().tool, { ...dnsExact, requirements: [{ field: "sku", value: "7654321" }] });
  expect(mismatched.comparison.offers[0]?.status).toBe("rejected");
  expect(mismatched.comparison.available).toEqual([]);
});
test("переход DNS на карточку не обходит проверку технического варианта и реестра", async () => {
  const b = dnsLandingBoundary({ arrive: url => url.origin === "https://www.dns-shop.ru" ? dnsLanding : url.href });
  const result = await runShopping(b.tool, { ...dnsExact, variantRequirements: direct.variantRequirements });
  expect(result.coverage[0]).toMatchObject({ pages: 1, candidates: 1, checkedCards: 1 });
  expect(result.comparison.available[0]?.proof?.status).toBe("confirmed");
  expect(result.comparison.available[0]?.offer.variantDetails?.lengthMm).toBe(200);
  expect(b.events.filter(event => event === dnsLanding)).toEqual([]);
});
for (const [name, change] of [
  ["подмена URL", data => { data.offer.url = dnsLanding.replace("12345678", "22345678"); data.offer.productId = "22345678abcdd582"; data.offer.guid = "22345678-abcd-1234-9876-0000000d5820"; data.guid = data.offer.guid; data.productId = data.offer.productId; }],
  ["чужая модель", data => { data.offer.title = "Кабель Acme C25"; data.offer.model = "C25"; }],
  ["буквенный суффикс", data => { data.offer.title = "Кабель Acme C20X"; data.offer.model = "C20X"; }],
  ["только неполная модель", data => { data.offer.title = "Кабель Acme"; data.offer.model = null; }],
  ["код не совпал с URL", data => { data.offer.productId = "22345678abcdd582"; }],
  ["код корня не совпал с карточкой", data => { data.productId = "22345678abcdd582"; }],
  ["guid не совпал с URL", data => { data.guid = "22345678-abcd-1234-9876-0000000d5820"; }],
  ["отсутствует SKU", data => { data.offer.sku = null; }],
  ["некорректный SKU", data => { data.offer.sku = "sku-1234567"; }],
  ["чужой город", data => { data.offer.city = "Казань"; }],
] as [string, (data: DnsPayload) => void][]) test(`DNS arrival не подтверждает предложение: ${name}`, async () => {
  const b = dnsLandingBoundary();
  changeDnsPayload(b, change);
  const result = await runShopping(b.tool, dnsExact);
  expect(result.comparison.available).toEqual([]);
  expect(result.comparison.offers).toEqual([]);
  expect(result.coverage[0]?.reasons.length).toBeGreaterThan(0);
  expect(b.events.filter(event => event === "new_page")).toHaveLength(1);
  expect(b.events.filter(event => event === "evaluate_script")).toHaveLength(1);
});
test("карточка DNS должна совпадать с собственной моделью запроса, не просто со вторым финалистом", async () => {
  const b = dnsLandingBoundary({ document: () => dnsDocument({ title: "Кабель Acme C25", model: "C25" }) });
  const result = await runShopping(b.tool, { ...dnsExact, selection: { kind: "product", models: ["Acme C20", "Acme C25"] } });
  expect(result.comparison.available).toEqual([]);
  expect(result.coverage[0]?.pages).toBe(1);
  expect(b.events.filter(event => event === "new_page")).toHaveLength(1);
});
test("уже открытая карточка DNS и вторая модель делят пять мест без повторного чтения", async () => {
  const items = Array.from({ length: 5 }, (_, i) => ({ id: `${i + 2}2345678abcdd582`, sku: `${i + 2}234567`, title: "Кабель Acme C25" }));
  const b = dnsLandingBoundary({
    arrive: url => url.pathname === "/search/" && url.searchParams.get("q") === "Acme C20" ? dnsLanding : url.href,
    document: location => {
      if (location.pathname === "/search/") return dnsListingDocument(items);
      if (location.href === dnsLanding) return dnsDocument({ title: "Кабель Acme C20" });
      const id = location.pathname.split("/")[2];
      return dnsDocument({ title: "Кабель Acme C25", model: "C25", sku: items.find(item => item.id === id)!.sku, guid: `${id.slice(0, 8)}-${id.slice(8, 12)}-1234-9876-0000000${id.slice(12)}0` });
    },
  });
  const result = await runShopping(b.tool, { ...dnsExact, requirements: [], selection: { kind: "product", models: ["Acme C20", "Acme C25"] } });
  expect(result.coverage[0]).toMatchObject({ pages: 2, candidates: 6, checkedCards: 5, limited: true });
  expect(result.comparison.available.map(item => item.offer.sku)).toEqual(["1234567", "2234567", "3234567", "4234567", "5234567"]);
  expect(b.events.filter(event => event === "new_page")).toHaveLength(6);
  expect(b.events.filter(event => event === dnsLanding)).toEqual([]);
});
for (const decision of ["continue", "cancel"] as const) test(`DNS arrival сохраняется до решения на паузе второй модели: ${decision}`, async () => {
  let paused = true;
  const b = dnsLandingBoundary({
    arrive: url => url.searchParams.get("q") === "Acme C20" ? dnsLanding : url.href,
    document: location => {
      if (location.href === dnsLanding) return dnsDocument({ title: "Кабель Acme C20" });
      if (!paused) return dnsListingDocument([]);
      return { querySelector: () => null, querySelectorAll: (selector: string) => selector.includes("captcha") ? [{ closest: () => null, querySelectorAll: () => [], getClientRects: () => [{ width: 1, height: 1 }] }] : [] };
    },
  });
  const request: Query = { ...dnsExact, selection: { kind: "product", models: ["Acme C20", "Acme C25"] } };
  const first = await runShopping(b.tool, request);
  expect(first.state).toBe("paused");
  expect(first.coverage[0]).toMatchObject({ pages: 2, candidates: 1, checkedCards: 1 });
  expect(first.comparison.offers).toEqual([]);
  const before = [...b.events];
  expect((await runShopping(b.tool, request)).state).toBe("paused");
  expect(b.events).toEqual(before);
  paused = false;
  const result = await resumeShopping(b.tool, decision);
  expect(result?.state).toBe(decision === "continue" ? "complete" : "stopped");
  expect(result?.coverage[0]?.checkedCards).toBe(1);
  expect(result?.comparison.available.map(item => item.offer.sku)).toEqual(decision === "continue" ? ["1234567"] : []);
  expect(b.events.filter(event => event === "new_page")).toHaveLength(2);
  if (decision === "cancel") expect(b.events).toEqual(before);
});

async function withPublic<T>(fn: () => Promise<T>, count = 0, next = false, options: { seller?: string; emptySecond?: boolean; requests?: string[]; search?: SearchPages } = {}): Promise<T> {
  const saved = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    options.requests?.push(url);
    if (url.includes("market.yandex.ru")) return new Response('<noframes data-apiary="patch">' + JSON.stringify({ collections: { visibleSearchResult: { v: { total: 0 } } } }) + '</noframes>');
    if (!url.startsWith("https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=")) throw new Error("Неожиданный синтетический HTTP-адрес");
    const inner = new URL(url).searchParams.get("url") ?? "";
    if (options.search) {
      const address = new URL(inner, "https://www.ozon.ru");
      const text = address.searchParams.get("text") ?? "";
      const fixture = options.search(text, Number(address.searchParams.get("page")));
      if (fixture.mode === "blocked") return new Response("Доступ запрещён", { status: 403 });
      if (fixture.mode === "render") return new Response("{}");
      return new Response(JSON.stringify({ widgetStates: searchWidgets(fixture, text, Number(address.searchParams.get("page"))) }));
    }
    const empty = options.emptySecond && new URL(inner, "https://www.ozon.ru").searchParams.get("page") === "2";
    const items = Array.from({ length: empty ? 0 : count }, (_, i) => ({ sku: String(123 + i), sellerId: options.seller, action: { link: `/product/cable-${123 + i}/` }, mainState: [{ type: "textAtom", textAtom: { text: "Кабель" } }] }));
    return new Response(JSON.stringify({ widgetStates: { "tileGridDesktop-1": { items }, "megaPaginator-1": { nextPage: next ? "/search/?text=%D0%BA%D0%B0%D0%B1%D0%B5%D0%BB%D1%8C&page=2" : null } } }));
  }) as typeof fetch;
  try { return await fn(); } finally { globalThis.fetch = saved; }
}
for (const code of ["TAB_LIST_REQUIRED", "SESSION_IN_USE", "BROWSER_POOL_CLOSED", "BROWSER_BOOTSTRAP_FAILED", "BROWSER_VERSION_MISMATCH", "BROWSER_CATALOG_MISMATCH", "BROWSER_PROFILE_UNSUPPORTED", "INVALID_BROWSER_ARGUMENTS", "EVALUATE_SCRIPT_SYNTAX_ERROR", "BROWSER_CALL_UNCERTAIN", "TOKEN_SECRET_FIXTURE", undefined]) {
  for (const card of [false, true]) test(`технический list_pages ${code ?? "без кода"} не блокировка магазина, карточка=${card}`, async () => {
    const b = boundary();
    const original = b.tool.mcp__chrome_devtools_list_pages;
    b.tool.mcp__chrome_devtools_list_pages = async args => {
      const result = await original(args) as { details: { structuredContent: Record<string, unknown>; isError?: boolean; rawContent?: unknown } };
      result.details.isError = true;
      Object.assign(result.details.structuredContent, { ...(code === undefined ? {} : { errorCode: code }), message: "PERMISSION_DENIED secret-fixture", url: "https://example.org/secret-fixture" });
      result.details.rawContent = "secret-fixture";
      return result;
    };
    const result = await runShopping(b.tool, card ? { ...direct, variantRequirements: undefined } : { ...query, sources: ["dns", "ozon"] });
    expect(result.state).toBe("stopped");
    expect(result.stop?.reason).toBe("uncertain_outcome");
    expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_operation", value: `list_pages: ${code === "TOKEN_SECRET_FIXTURE" || code === undefined ? "unknown" : code}` }));
    let cause = code;
    if (code === undefined) cause = "missing_code";
    else if (code === "TOKEN_SECRET_FIXTURE") cause = "unknown_code";
    expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: `response:list_pages:${cause}` }));
    expect(result.coverage[0]?.status).toBe("technical_error");
    expect(result.coverage[1]?.pages ?? 0).toBe(0);
    expect(result.comparison.offers).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/secret-fixture|TOKEN_SECRET/);
    expect(b.events).toEqual(["get_server_version", "list_pages"]);
  });
}
for (const [stage, expectedStage] of [["admission", "admission"], ["admission:secret-fixture", "unknown"]] as const) {
  for (const card of [false, true]) test(`runtime сохраняет безопасную стадию ${expectedStage}, карточка=${card}`, async () => {
    const b = boundary();
    const list = b.tool.mcp__chrome_devtools_list_pages;
    b.tool.mcp__chrome_devtools_list_pages = async args => {
      const result = await list(args) as { details: { structuredContent: Record<string, unknown>; rawContent?: unknown } };
      Object.assign(result.details.structuredContent, {
        errorCode: "TAB_LIST_REQUIRED",
        diagnostic: { stage, message: "secret-fixture" },
        errorMessage: "secret-fixture",
      });
      result.details.rawContent = "secret-fixture";
      return result;
    };
    const result = await runShopping(b.tool, card ? { ...direct, variantRequirements: undefined } : { ...query, sources: ["dns", "ozon"] });
    expect(result.state).toBe("stopped");
    expect(result.stop?.reason).toBe("uncertain_outcome");
    expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_stage", value: expectedStage }));
    expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: "response:list_pages:TAB_LIST_REQUIRED" }));
    expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_operation", value: "list_pages: TAB_LIST_REQUIRED" }));
    expect(result.coverage[0]?.status).toBe("technical_error");
    expect(result.coverage[1]?.pages ?? 0).toBe(0);
    expect(result.comparison.offers).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("secret-fixture");
    expect(b.events).toEqual(["get_server_version", "list_pages"]);
  });
}
for (const [code, reason, status] of [["PERMISSION_DENIED", "denied", "blocked"], ["CANCELLED", "cancelled", "blocked"]] as const) test(`DNS сохраняет явную остановку ${code}`, async () => {
  const b = boundary();
  const original = b.tool.mcp__chrome_devtools_list_pages;
  b.tool.mcp__chrome_devtools_list_pages = async args => {
    const result = await original(args) as { details: { structuredContent: Record<string, unknown> } };
    result.details.structuredContent.errorCode = code;
    return result;
  };
  const result = await runShopping(b.tool, { ...query, sources: ["dns"] });
  expect(result.stop?.reason).toBe(reason);
  expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_operation", value: `list_pages: ${code}` }));
  expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: `response:list_pages:${code}` }));
  expect(result.coverage[0]?.status).toBe(status);
  expect(b.events).toEqual(["get_server_version", "list_pages"]);
});
test("threeSources: каждый источник получает явный охват", async () => {
  const b = boundary();
  const result = await withPublic(() => runShopping(b.tool, query));
  expect(result.coverage.map(item => item.source)).toEqual(["dns", "yandex_market", "ozon"]);
  expect(result.coverage.every(item => item.status === "empty" && item.pages === 1)).toBe(true);
  expect(result.coverage.flatMap(item => item.reasons)).toEqual([]);
});
test("закрытый HTTP header шаблон Маркета сохраняет кандидатов и продолжает следующий магазин", async () => {
  const b = boundary();
  const marketUrl = "https://market.yandex.ru/card/cable/123?sku=sku1&wareId=offer1&uniqueId=shop1";
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const address = String(input);
    requests.push(address);
    if (address.startsWith("https://market.yandex.ru/search?")) return new Response('<script>if(a<e.length&&n>0){};if(j<i.length&&m>1){}</script><header data-zone-name="header"><div><dialog class="template" aria-labelledby="label"><header>Город</header><span id="label">Выбор города</span></dialog></div></header><noframes data-apiary="patch">' + JSON.stringify({ collections: {
      productShowPlace: { p: { productId: "123", productSnippetId: "prime-offer1", urls: { direct: marketUrl } } },
      productSnippet: { "prime-offer1": { productPayload: { title: { value: "Кабель" }, cartButton: { price: { valueFmt: "2 300" } } }, baobabPayload: { wareId: "offer1", shopId: "shop1", marketSku: "sku1" } } },
      visibleSearchResult: { r: { hasNextPage: false } },
    } }) + '</noframes>');
    if (address.startsWith("https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=")) return new Response(JSON.stringify({ widgetStates: { "tileGridDesktop-1": { items: [] } } }));
    throw new Error("Неожиданный HTTP-адрес");
  }) as typeof fetch;
  const result = await runShopping(b.tool, { ...query, sources: ["yandex_market", "ozon"] });
  expect(result.state).toBe("complete");
  expect(result.coverage[0]).toMatchObject({ source: "yandex_market", candidates: 1, checkedCards: 1 });
  expect(result.coverage[1]).toMatchObject({ source: "ozon", status: "empty", pages: 1 });
  expect(result.comparison.offers[0]?.offer.url).toBe(marketUrl);
  expect(requests.some(address => address.startsWith("https://www.ozon.ru/"))).toBe(true);
});
for (const dialog of ['<dialog open></dialog>', '<div role="&#100;ialog"></div>']) test(`настоящий HTTP диалог после script останавливает runtime: ${dialog}`, async () => {
  const b = boundary();
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return new Response('<script>if(a<e.length&&n>0){}</script>' + dialog + '<noframes data-apiary="patch">' + JSON.stringify({ collections: { visibleSearchResult: { v: { total: 0 } } } }) + '</noframes>');
  }) as typeof fetch;
  const result = await runShopping(b.tool, { ...query, sources: ["yandex_market", "ozon"] });
  expect(result.state).toBe("stopped");
  expect(result.coverage[0]?.status).toBe("manual_check");
  expect(result.coverage[0]?.reasons).toContain("dialog");
  expect(result.coverage[1]?.pages).toBe(0);
  expect(result.comparison.offers).toEqual([]);
  expect(requests).toHaveLength(1);
  expect(b.events).toEqual([]);
});
for (const marker of ['<!-->', '<!--->']) test(`перекрывающийся script маркер ${marker} сохраняет остановку runtime`, async () => {
  const b = boundary();
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return new Response('<script>' + marker + '<script></script><dialog open></dialog></script><noframes data-apiary="patch">' + JSON.stringify({ collections: { visibleSearchResult: { v: { total: 0 } } } }) + '</noframes>');
  }) as typeof fetch;
  const result = await runShopping(b.tool, { ...query, sources: ["yandex_market", "ozon"] });
  expect(result.state).toBe("stopped");
  expect(result.coverage[0]?.status).toBe("manual_check");
  expect(result.coverage[0]?.reasons).toContain("dialog");
  expect(result.coverage[1]?.pages).toBe(0);
  expect(result.comparison.offers).toEqual([]);
  expect(requests).toHaveLength(1);
  expect(b.events).toEqual([]);
});
test("singleLink: реальные адаптеры и сериализованный скрипт подтверждают точный вариант", async () => {
  const b = boundary();
  const result = await runShopping(b.tool, direct);
  expect(result.comparison.available[0]?.offer.variantDetails?.lengthMm).toBe(200);
  expect(result.comparison.available[0]?.proof?.status).toBe("confirmed");
  expect(result.comparison.lowestPrice[0]?.offer.priceKopecks).toBe(100000);
  expect(result.comparison.lowestTotal).toEqual([]);
  expect(result.coverage.map(item => [item.source, item.pages, item.checkedCards])).toEqual([["ozon", 0, 1]]);
  expect(b.pages.size).toBe(0);
});
test("поиск Ozon подтверждает обогащённую карточку по точному SKU, ссылке и известному продавцу", async () => {
  const b = boundary();
  const result = await withPublic(() => runShopping(b.tool, { ...query, sources: ["ozon"], variantRequirements: direct.variantRequirements }), 1, false, { seller: "s" });
  expect(result.comparison.available.map(item => [item.offer.sku, item.offer.sellerId, item.offer.variant])).toEqual([["123", "s", "20 cm"]]);
  expect(result.comparison.available[0]?.proof?.status).toBe("confirmed");
  expect(result.comparison.available[0]?.offer.variantDetails?.speedGbps).toBe(40);
});
for (const [name, options, seller] of [
  ["смена продавца", { seller: "other" }, "s"],
  ["неизвестный продавец выдачи", {}, undefined],
  ["неизвестный продавец карточки", { seller: null }, "s"],
  ["смена SKU", { sku: "124" }, "s"],
  ["неизвестный вариант", { omit: ["Длина"] }, "s"],
  ["неизвестное обязательное свойство", { omit: ["Скорость передачи данных"] }, "s"],
  ["несоответствие скорости", { speed: "20 Gbps" }, "s"],
] as const) test(`поиск Ozon не ранжирует: ${name}`, async () => {
  const b = boundary(options);
  const result = await withPublic(() => runShopping(b.tool, { ...query, sources: ["ozon"], variantRequirements: direct.variantRequirements }), 1, false, { seller });
  expect(result.comparison.offers.length).toBe(1);
  expect(result.comparison.available).toEqual([]);
});
for (const unreadableSku of ["123", "124"]) test(`читаемая карточка сохраняет охват кандидатов при нераспознанной карточке ${unreadableSku}`, async () => {
  const unreadableUrl = `https://www.ozon.ru/product/cable-${unreadableSku}/`;
  const b = boundary({ skuFromUrl: true, unrecognizedCards: [unreadableUrl] });
  const result = await withPublic(() => runShopping(b.tool, { ...query, sources: ["ozon"] }), 2, false, { seller: "s" });
  expect(result.state).toBe("complete");
  expect(result.coverage[0]).toMatchObject({ status: "candidates", candidates: 2, checkedCards: 2 });
  expect(result.comparison.available.map(item => item.offer.sku)).toEqual([unreadableSku === "123" ? "124" : "123"]);
  const failed = result.comparison.offers.find(item => item.offer.sku === unreadableSku);
  expect(failed).toMatchObject({ status: "insufficient_data", proof: null, offer: { url: unreadableUrl, priceKopecks: null, city: null, inStock: null, orderable: null } });
  expect(failed?.reasons.join(" ")).toContain("unknown_card");
  expect(result.coverage[0]?.reasons.join(" ")).toContain(unreadableUrl);
  expect(result.coverage[0]?.reasons.join(" ")).toContain("unknown_card");
});
test("только нераспознанные карточки сохраняют явный сбой охвата и неизвестные условия", async () => {
  const b = boundary({ unrecognizedCards: ["https://www.ozon.ru/product/cable-123/", "https://www.ozon.ru/product/cable-124/"] });
  const result = await withPublic(() => runShopping(b.tool, { ...query, sources: ["ozon"] }), 2, false, { seller: "s" });
  expect(result.coverage[0]).toMatchObject({ status: "unrecognized", candidates: 2, checkedCards: 2 });
  expect(result.comparison.available).toEqual([]);
  expect(result.comparison.offers.map(item => [item.status, item.offer.priceKopecks])).toEqual([["insufficient_data", null], ["insufficient_data", null]]);
});
for (const emptySecond of [true, false]) test(`вторая страница не скрывает сбой всех карточек: ${emptySecond ? "пустая выдача" : "дубликаты"}`, async () => {
  const b = boundary({ unrecognizedCards: ["https://www.ozon.ru/product/cable-123/", "https://www.ozon.ru/product/cable-124/"] });
  const result = await withPublic(() => runShopping(b.tool, { ...query, sources: ["ozon"] }), 2, true, { seller: "s", emptySecond });
  expect(result.state).toBe("complete");
  expect(result.coverage[0]).toMatchObject({ status: "unrecognized", pages: 2, checkedCards: 2 });
  expect(result.comparison.available).toEqual([]);
  expect(result.comparison.offers.map(item => [item.offer.sku, item.status, item.offer.priceKopecks])).toEqual([["123", "insufficient_data", null], ["124", "insufficient_data", null]]);
  expect(result.coverage[0]?.reasons.join(" ")).toContain("unknown_card");
});
test("нераспознанная прямая ссылка не становится успешным охватом", async () => {
  const result = await runShopping(boundary({ unrecognizedCards: [direct.url!] }).tool, direct);
  expect(result.coverage[0]).toMatchObject({ status: "unrecognized", pages: 0, candidates: 1, checkedCards: 1 });
  expect(result.comparison.offers).toEqual([]);
  expect(result.coverage[0]?.reasons.join(" ")).toContain("unknown_card");
});
test("пустая вторая страница не отменяет кандидатов первой страницы", async () => {
  const b = boundary();
  const result = await withPublic(() => runShopping(b.tool, { ...query, sources: ["ozon"] }), 1, true, { seller: "s", emptySecond: true });
  expect(result.coverage[0]).toMatchObject({ status: "candidates", pages: 2, candidates: 1, checkedCards: 1 });
  expect(result.comparison.available.length).toBe(1);
});
for (const invalid of [
  { url: "https://example.invalid/product/cable-123/?secret=SECRET_MARKER" },
  { url: "https://user:SECRET_MARKER@www.ozon.ru/product/cable-123/" },
  { url: "https://www.ozon.ru/product/cable-123/?unknown=SECRET_MARKER" },
  { url: "https://www.ozon.ru/product/cable-123/#SECRET_MARKER" },
  { url: direct.url, text: "SECRET_MARKER" },
  { text: "кабель", token: "SECRET_MARKER" },
  { text: "кабель", sources: ["SECRET_MARKER"] },
  { text: "кабель", requirements: [{ field: "цвет", value: "чёрный", secret: "SECRET_MARKER" }] },
  { text: "кабель", variantRequirements: { certification: "SECRET_MARKER" } },
  { text: "кабель", dnsDetails: { stock: true, token: "SECRET_MARKER" } },
  { text: "кабель", variantRequirements: { lengthMm: { min: 250, max: 200 }, secret: "SECRET_MARKER" } },
]) test(`недопустимый запрос не отправляется и не отражает секрет: ${Object.keys(invalid).join(",")}`, async () => {
  const b = boundary();
  const requests: string[] = [];
  const result = await withPublic(() => runShopping(b.tool, { city: "Москва", requirements: [], ...invalid } as Query), 0, false, { requests });
  expect(result.state).toBe("stopped");
  expect(result.query).toEqual({ text: "", city: "", requirements: [] });
  expect(JSON.stringify(result)).not.toContain("SECRET_MARKER");
  expect(b.events).toEqual([]);
  expect(requests).toEqual([]);
});
test("одновременный вызов в диалоге ждёт текущий проход без нового чтения", async () => {
  const b = boundary();
  const results = await Promise.all([runShopping(b.tool, direct), runShopping(b.tool, direct)]);
  expect(results.map(result => result.comparison.available.length)).toEqual([1, 1]);
  expect(b.events.filter(event => event === direct.url).length).toBe(1);
});
test("dnsDetails: явный запрос сохраняет магазины, неизвестную упаковку и недельные средние отдельно", async () => {
  const b = boundary({ dnsCard: true });
  const result = await runShopping(b.tool, { url: "https://www.dns-shop.ru/product/12345678abcdd582/", city: "Москва", requirements: [], dnsDetails: { stock: true, history: true } });
  const details = result.comparison.offers[0]?.dnsDetails;
  expect(details?.status).toBe("ok");
  if (details?.status !== "ok") throw new Error("Нет дополнительных сведений DNS");
  expect(details.stores[0]?.maxCountWithWrapped).toBeNull();
  expect(details.stores[0]?.maxCount).toBe(1);
  expect(details.weeklyPrices).toEqual([{ week: "Неделя 1", averageKopecks: 90000 }]);
  expect(details.storesComplete).toBe(false);
  expect(result.comparison.available[0]?.offer.priceKopecks).toBe(100000);
});
test("пауза сохраняет уже проверенные предложения и останавливает следующие карточки", async () => {
  const b = boundary({ pauseCard: "https://www.ozon.ru/product/cable-124/" });
  const result = await withPublic(() => runShopping(b.tool, { ...query, sources: ["ozon"] }), 3);
  expect(result.state).toBe("paused");
  expect(result.comparison.offers.map(item => item.offer.sku)).toEqual(["123"]);
  expect(result.coverage[0]?.checkedCards).toBe(2);
  expect(b.events.some(event => event.includes("cable-125"))).toBe(false);
  await resumeShopping(b.tool, "cancel");
});
test("missingCity: уточнение до любого чтения", async () => {
  const b = boundary();
  const result = await runShopping(b.tool, { ...query, city: "" });
  expect(result.coverage[0]?.reasons.join(" ")).toMatch(/город/);
  expect(b.events).toEqual([]);
});
test("limits: не более пяти карточек и двух страниц", async () => {
  const b = boundary();
  const result = await withPublic(() => runShopping(b.tool, { ...query, sources: ["ozon"] }), 8, true);
  expect(result.coverage[0]?.checkedCards).toBe(5);
  expect(result.coverage[0]?.limited).toBe(true);
  expect(result.coverage[0]?.pages).toBeLessThanOrEqual(2);
});
test("переходит по второй штатной странице и не проверяет дубликат карточки", async () => {
  const b = boundary();
  const result = await withPublic(() => runShopping(b.tool, { ...query, sources: ["ozon"] }), 1, true);
  expect(result.coverage[0]?.pages).toBe(2);
  expect(result.coverage[0]?.checkedCards).toBe(1);
});
test("DNS капча сохраняет паузу до явного продолжения и затем возвращает пустой охват", async () => {
  const b = boundary({ captcha: true });
  const request = { ...query, sources: ["dns"] as const };
  const first = await runShopping(b.tool, { ...request, sources: [...request.sources] });
  expect(first.state).toBe("paused");
  expect(first.pause?.reason).toBe("captcha");
  const reads = b.events.length;
  expect((await runShopping(b.tool, query)).state).toBe("paused");
  expect(b.events.length).toBe(reads);
  b.clear();
  const resumed = await resumeShopping(b.tool, "continue");
  expect(resumed?.state).toBe("complete");
  expect(resumed?.coverage[0]?.status).toBe("empty");
  expect(resumed?.comparison.available).toEqual([]);
});
test("отмена паузы не читает страницу повторно", async () => {
  const b = boundary({ captcha: true });
  expect((await runShopping(b.tool, direct)).state).toBe("paused");
  const before = b.events.length;
  const result = await resumeShopping(b.tool, "cancel");
  expect(result?.state).toBe("stopped");
  expect(result?.stop?.reason).toBe("cancelled");
  expect(b.events.length).toBe(before);
  expect(await resumeShopping(b.tool, "continue")).toBeNull();
});
test("pauseAll: нет автоматического повтора, наружу не выходит внутренняя вкладка", async () => {
  const b = boundary({ captcha: true });
  const first = await runShopping(b.tool, direct);
  expect(first.state).toBe("paused");
  expect(first.pause?.reason).toBe("captcha");
  expect(JSON.stringify(first)).not.toMatch(/targetId|browserGeneration|extractor|pageId/);
  const count = b.events.length;
  expect((await runShopping(b.tool, query)).state).toBe("paused");
  expect(b.events.length).toBe(count);
  b.clear();
  const result = await resumeShopping(b.tool, "continue");
  expect(result?.comparison.available.length).toBe(1);
  expect(b.events.filter(event => event === direct.url).length).toBe(1);
});
test("resumeOriginalOnly: смена исходной цели останавливает, новая вкладка не подменяет старую", async () => {
  const b = boundary({ captcha: true });
  expect((await runShopping(b.tool, direct)).state).toBe("paused");
  b.pages.clear(); b.clear();
  const result = await resumeShopping(b.tool, "continue");
  expect(result?.state).toBe("stopped");
  expect(result?.stop?.reason).toBe("target_lost");
  expect(b.events.filter(event => event === direct.url).length).toBe(1);
});
for (const body of [JSON.stringify({ error: "captcha" }), JSON.stringify({ error: "login_required" }), '<html><title>Captcha</title></html>', '<form action="/login"></form>']) test(`HTTP challenge останавливает весь проход: ${body}`, async () => {
  const b = boundary();
  let reads = 0;
  globalThis.fetch = (async () => { reads++; return new Response(body); }) as typeof fetch;
  const result = await runShopping(b.tool, { ...query, sources: ["ozon", "dns"] });
  expect(result.state).toBe("stopped");
  expect(result.coverage[0]?.status).toBe("manual_check");
  expect(result.coverage[1]?.pages).toBe(0);
  expect(reads).toBe(1);
  expect(b.events).toEqual([]);
  expect(await resumeShopping(b.tool, "continue")).toBeNull();
});
test("JSON challenge карточки приостанавливает весь runtime без закрытия", async () => {
  const b = boundary({ jsonChallenge: "captcha" });
  const result = await runShopping(b.tool, direct);
  expect(result.state).toBe("paused");
  expect(b.pages.size).toBe(1);
  expect(b.events.filter(event => event === "close_page")).toEqual([]);
  await resumeShopping(b.tool, "cancel");
});
test("обычный товар Ozon подтверждает исходное название общего требования", async () => {
  const b = boundary({ omit: ["Длина"], color: true });
  const result = await runShopping(b.tool, { url: direct.url, city: "Москва", requirements: [{ field: "Цвет товара", value: "Чёрный" }] });
  expect(result.comparison.available.length).toBe(1);
  expect(result.comparison.available[0]?.offer.variant).toBeNull();
});
for (const extra of ["secret-fixture", "constructor", "__proto__"]) test(`отказ первого адреса Ozon безопасен во всём результате: ${extra}`, async () => {
  const requests: string[] = [];
  const b = boundary({ landing: requested => `https://www.ozon.ru/category/secret-fixture/?text=${encodeURIComponent(requested.searchParams.get("text")!)}&category_was_predicted=true&deny_category_prediction=true&${extra}=secret-fixture` });
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { requests, search: () => ({ items: [], mode: "render" }) });
  expect(result.state).toBe("stopped");
  expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "browser_diagnostic", value: "guard:list_pages:first_url_rejected" }));
  expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "ozon_route", value: "search:category_one" }));
  expect(result.stop?.evidence).toContainEqual(expect.objectContaining({ field: "ozon_reason", value: "unknown_parameter" }));
  expect(JSON.stringify(result)).not.toContain("secret-fixture");
  expect(b.events.filter(event => event === "new_page")).toHaveLength(1);
  expect(b.events).not.toContain("evaluate_script");
  expect(b.events).not.toContain("close_page");
  expect(requests).toHaveLength(1);
});
const selectedQuery: Query = { ...query, sources: ["ozon"], selection: { kind: "product", models: ["Acme C20", "Acme C25"] } };
const firstModelItems = Array.from({ length: 5 }, (_, i) => ({ sku: String(123 + i), title: "Acme C20", seller: `s${i}` }));
const secondModelItem = { sku: "128", title: "Acme C25", seller: "s5" };
const selectedCards = Object.fromEntries([...firstModelItems, secondModelItem].map(item => [item.sku, { ...item, model: item.sku === "128" ? "C25" : "C20" }]));
for (const models of [[], ["Acme C20"]]) test(`Ozon category читает вторую страницу и объясняет остаток: ${models.length}`, async () => {
  const searches: [string, number][] = [];
  const search: SearchPages = (_, page) => ({ items: [{ sku: page === 1 ? "123" : "124", title: "Acme C20" }], next: true });
  const b = boundary({ skuFromUrl: true, search, landing: requested => {
    if (requested.pathname === "/search/" && requested.searchParams.get("page") === "1") return `https://www.ozon.ru/category/cables-123/?category_was_predicted=true&deny_category_prediction=true&text=${encodeURIComponent(requested.searchParams.get("text")!)}`;
    return requested.href;
  } });
  const result = await withPublic(() => runShopping(b.tool, { ...selectedQuery, selection: { kind: "product", models } }), 0, false, { search: (text, page) => {
    searches.push([text, page]);
    return { ...search(text, page), mode: page === 1 ? "render" : undefined };
  } });
  const text = models[0] ?? "кабель";
  expect(searches).toEqual([[text, 1], [text, 2]]);
  expect(result.state).toBe("complete");
  expect(result.coverage[0]).toMatchObject({ pages: 2, candidates: 2, checkedCards: 2, limited: true });
  expect(result.coverage[0]?.reasons.join(" ")).toMatch(/страниц/iu);
  expect(result.comparison.available.map(item => item.offer.sku)).toEqual(["123", "124"]);
  expect(openedSkus(b.events)).toEqual(["123", "124"]);
});
const marketSyrupUrl = "https://market.yandex.ru/card/syrup/123?sku=sku1&wareId=offer1&uniqueId=shop1";
function marketDocument(title: string, url: string) {
  const identity = { productId: "123", skuId: "sku1", wareId: "offer1", supplierId: "shop1" };
  const patch = { collections: {
    allPrices: { a: { baobab: identity } }, titleV2: { t: { title } }, shopInfo: { s: { shopId: "shop1" } },
    offer: { o: { baobab: identity, delivery: { inStock: true } } },
    price: { p: { oldPrices: [{ type: "regular", price: { value: 1000 } }] } },
  } };
  const sale = { getAttribute: () => url, querySelectorAll: (selector: string) => selector === "button" ? [{ textContent: "В корзину", checkVisibility: () => true, matches: () => false, closest: () => null }] : [] };
  const product = { querySelector: () => ({ getAttribute: () => "sku1" }), querySelectorAll: (selector: string) => selector.startsWith('[itemprop="offers"]') ? [sale] : [] };
  return { body: { innerText: "" }, querySelector: () => null, querySelectorAll: (selector: string) => {
    if (selector === 'noframes[data-apiary="patch"]') return [{ textContent: JSON.stringify(patch) }];
    if (selector === 'header [aria-label="Город"]') return [{ textContent: "Москва" }];
    if (selector === 'main [itemscope][itemtype="https://schema.org/Product"]') return [product];
    return [];
  } };
}
test("точное предложение во втором магазине отменяет расширение первого", async () => {
  const b = boundary({ skuFromUrl: true, cards: syrupCards([packSyrup]), marketTitle: exactSyrup });
  const reads: string[] = [];
  globalThis.fetch = (async input => {
    const url = String(input); reads.push(url);
    if (url.startsWith("https://www.ozon.ru/")) return new Response(JSON.stringify({ widgetStates: searchWidgets({ items: [{ sku: "125", title: "Barline Сироп премиальный 375 мл" }, { sku: "123", title: packSyrup }] }, syrup.text!) }));
    if (url.startsWith("https://market.yandex.ru/search?")) return new Response('<noframes data-apiary="patch">' + JSON.stringify({ collections: {
      productShowPlace: { p: { productId: "123", productSnippetId: "prime-offer1", urls: { direct: marketSyrupUrl } } },
      productSnippet: { "prime-offer1": { productPayload: { title: { value: exactSyrup } }, baobabPayload: { wareId: "offer1", shopId: "shop1", marketSku: "sku1" } } },
      visibleSearchResult: { r: { hasNextPage: false } },
    } }) + '</noframes>');
    if (url.startsWith("https://market.yandex.ru/card/")) return new Response("{}");
    throw new Error("Неожиданный адрес");
  }) as typeof fetch;
  const result = await runShopping(b.tool, { ...syrup, sources: ["ozon", "yandex_market"] });
  expect(result.coverage.map(item => item.expanded)).toEqual([false, false]);
  expect(result.comparison.available[0]?.offer.source).toBe("yandex_market");
  expect(result.comparison.alternatives ?? []).toEqual([]);
  expect(openedSkus(b.events)).toEqual([]);
  expect(reads.filter(url => url.includes("/search?") || url.includes("composer-api"))).toHaveLength(2);
});
test("фасовки всех магазинов проверяются до выбора второй страницы", async () => {
  const b = boundary({ skuFromUrl: true, cards: syrupCards([packSyrup, exactSyrup]), marketTitle: packSyrup });
  const searches: [string, number][] = [];
  globalThis.fetch = (async input => {
    const url = String(input);
    if (url.startsWith("https://www.ozon.ru/")) {
      const address = new URL(new URL(url).searchParams.get("url")!, "https://www.ozon.ru");
      const page = Number(address.searchParams.get("page"));
      searches.push([address.searchParams.get("text")!, page]);
      if (page === 2) {
        expect(openedSkus(b.events)).toEqual(["123"]);
        expect(b.events).toContain(marketSyrupUrl);
      }
      return new Response(JSON.stringify({ widgetStates: searchWidgets({ items: [{ sku: page === 1 ? "123" : "124", title: page === 1 ? packSyrup : exactSyrup }], next: page === 1 }, address.searchParams.get("text")!, page) }));
    }
    if (url.startsWith("https://market.yandex.ru/search?")) return new Response('<noframes data-apiary="patch">' + JSON.stringify({ collections: {
      productShowPlace: { p: { productId: "123", productSnippetId: "prime-offer1", urls: { direct: marketSyrupUrl } } },
      productSnippet: { "prime-offer1": { productPayload: { title: { value: packSyrup } }, baobabPayload: { wareId: "offer1", shopId: "shop1", marketSku: "sku1" } } },
      visibleSearchResult: { r: { hasNextPage: false } },
    } }) + '</noframes>');
    if (url.startsWith("https://market.yandex.ru/card/")) return new Response("{}");
    throw new Error("Неожиданный адрес");
  }) as typeof fetch;
  const result = await runShopping(b.tool, { ...syrup, sources: ["ozon", "yandex_market"] });
  expect(searches).toEqual([["сироп Barline Ваниль 375 мл", 1], ["сироп Barline Ваниль 375 мл", 2]]);
  expect(result.coverage.map(item => item.expanded)).toEqual([false, false]);
  expect(result.comparison.available[0]?.offer.sku).toBe("124");
  expect(result.comparison.alternatives ?? []).toEqual([]);
  expect(openedSkus(b.events)).toEqual(["123", "124"]);
});
for (const [text, slug] of [["Acme C20 cable", "acme-c20-cable"], ["cable Acme C20", "cable-acme-c20"]]) test(`уже открытая DNS-карточка учитывается один раз в режиме альтернатив: ${text}`, async () => {
  const landing = `https://www.dns-shop.ru/product/12345678abcdd582/${slug}/`;
  const b = dnsLandingBoundary({ arrive: () => landing, document: () => dnsDocument({ title: text }) });
  const request: Query = { ...dnsExact, text, alternatives: { kind: "coded", brand: "Acme", category: "cable", exactText: text, widerText: "Example D20 cable", replacementModel: "Example D20", allowPack: false, allowBrand: true } };
  const result = await runShopping(b.tool, request);
  expect(result.comparison.offers[0]).toMatchObject({ status: "confirmed", reasons: [] });
  expect(result.coverage[0]).toMatchObject({ checkedCards: 1, pages: 1, expanded: false });
  expect(result.comparison.available[0]?.offer.source).toBe("dns");
  expect(b.events.filter(event => event === "new_page")).toHaveLength(1);
});
test("сбой дополнительных сведений DNS сохраняет карточку и прекращает новые замены", async () => {
  const items = [{ id: "12345678abcdd582", sku: "1234567", title: packSyrup }, { id: "22345678abcdd582", sku: "2234567", title: brandSyrup }];
  const b = boundary({ dnsCard: true, dnsPage: location => {
    if (location.pathname === "/search/") return dnsListingDocument(items);
    const item = items.find(item => location.pathname.includes(item.id))!;
    return dnsDocument({ title: item.title, sku: item.sku, guid: `${item.id.slice(0, 8)}-${item.id.slice(8, 12)}-1234-9876-0000000${item.id.slice(12)}0`, properties: [] });
  } });
  changeDnsPayload(b, data => { if (Object.hasOwn(data, "stores")) Object.assign(data, { status: "unrecognized" }); });
  const result = await runShopping(b.tool, { ...syrup, sources: ["dns"], dnsDetails: { stock: true } });
  expect(result.coverage[0]).toMatchObject({ status: "unrecognized", checkedCards: 1, pages: 1, expanded: false });
  expect(result.comparison.alternatives?.map(item => item.alternative?.kind)).toEqual(["pack"]);
  expect(result.comparison.alternatives?.[0]?.dnsDetails?.status).toBe("unrecognized");
  expect(b.events.filter(event => event.includes("/product/22345678abcdd582/"))).toEqual([]);
});
test("неизвестные варианты сохраняют бюджет для точного товара расширения", async () => {
  const first = ["Корица", "Кардамон", "Мускат"].map((flavor, i) => ({ sku: String(101 + i), title: `Barline Сироп ${flavor} 375 мл` }));
  first.push(...["104", "105"].map(sku => ({ sku, title: packSyrup })));
  const cards = Object.fromEntries(first.map(item => [item.sku, { title: item.title, city: "", properties: [] }]));
  cards["106"] = { title: exactSyrup, city: "Москва", properties: [] };
  const b = boundary({ skuFromUrl: true, cards });
  const searches: string[] = [];
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { search: text => {
    searches.push(text);
    return { items: text === syrup.text ? first : [{ sku: "106", title: exactSyrup }] };
  } });
  expect(searches).toEqual([syrup.text, syrup.alternatives!.widerText]);
  expect(openedSkus(b.events)).toEqual(["104", "105", "106"]);
  expect(result.coverage[0]).toMatchObject({ pages: 2, expanded: true, checkedCards: 3 });
  expect(result.comparison.available.map(item => item.offer.sku)).toEqual(["106"]);
  expect(result.comparison.alternatives ?? []).toEqual([]);
});
for (const proven of [true, false]) test(`отложенная карточка после замены подтверждена=${proven}`, async () => {
  const generic = "Barline Сироп премиальный 375 мл";
  const b = boundary({ skuFromUrl: true, cards: { "101": { title: proven ? exactSyrup : generic, properties: [] }, "102": { title: packSyrup, properties: [] }, "103": { title: generic, properties: [] } } });
  const searches: [string, number][] = [];
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { search: (text, page) => {
    searches.push([text, page]);
    return { items: page === 1 ? [{ sku: "101", title: generic }, { sku: "102", title: packSyrup }] : [{ sku: "101", title: generic }, { sku: "103", title: generic }], next: page === 1 };
  } });
  expect(searches).toEqual([[syrup.text!, 1], [syrup.text!, 2]]);
  expect(openedSkus(b.events)).toEqual(proven ? ["102", "101"] : ["102", "101", "103"]);
  expect(result.coverage[0]?.reasons.join(" ")).toMatch(/повтор/iu);
  expect(result.comparison.available.map(item => item.offer.sku)).toEqual(proven ? ["101"] : []);
  expect(result.comparison.alternatives?.map(item => item.offer.sku) ?? []).toEqual(proven ? [] : ["102"]);
});
test("остаток бюджета отложенных сохраняет порядок двух выдач и единую причину лимита", async () => {
  const generic = "Barline Сироп премиальный 375 мл";
  const first = ["101", "102", "103"].map(sku => ({ sku, title: generic }));
  const second = ["101", "104", "105", "106", "107"].map(sku => ({ sku, title: generic }));
  const b = boundary({ skuFromUrl: true, cards: Object.fromEntries([...first, ...second].map(item => [item.sku, { title: generic, properties: [] }])) });
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { search: text => ({ items: text === syrup.text ? first : second }) });
  expect(openedSkus(b.events)).toEqual(["101", "102", "103", "104", "105"]);
  expect(result.coverage[0]).toMatchObject({ pages: 2, expanded: true, checkedCards: 5, limited: true });
  expect(result.coverage[0]?.reasons.filter(reason => /кандидаты.*лимита пяти карточек/iu.test(reason))).toHaveLength(1);
});
for (const failure of ["blocked", "denied", "pause"] as const) test(`отложенные не обходят расширение: ${failure}`, async () => {
  const generic = "Barline Сироп премиальный 375 мл";
  const expandedUrl = "https://www.ozon.ru/search/?text=%D1%81%D0%B8%D1%80%D0%BE%D0%BF+%D0%92%D0%B0%D0%BD%D0%B8%D0%BB%D1%8C&page=1";
  const b = boundary({ skuFromUrl: true, cards: { "101": { title: generic, properties: [] } }, search: () => ({ items: [] }), pauseCard: failure === "pause" ? expandedUrl : undefined });
  if (failure === "denied") {
    const original = b.tool.mcp__chrome_devtools_list_pages;
    b.tool.mcp__chrome_devtools_list_pages = async args => {
      const response = await original(args) as { details: { structuredContent: Record<string, unknown> } };
      response.details.structuredContent.errorCode = "PERMISSION_DENIED";
      return response;
    };
  }
  await withPublic(async () => {
    const result = await runShopping(b.tool, syrup);
    expect(openedSkus(b.events)).toEqual([]);
    if (failure === "pause") {
      expect(result.state).toBe("paused");
      expect((await resumeShopping(b.tool, "cancel"))?.state).toBe("stopped");
      expect(openedSkus(b.events)).toEqual([]);
    } else if (failure === "denied") expect(result.stop?.reason).toBe("denied");
    else expect(result.coverage[0]?.status).toBe("blocked");
  }, 0, false, { search: text => text === syrup.text ? { items: [{ sku: "101", title: generic }] } : { items: [], mode: failure === "blocked" ? "blocked" : "render" } });
});
for (const failure of ["unrecognized", "pause"] as const) test(`сбой или пауза самой отложенной карточки не открывает следующую: ${failure}`, async () => {
  const generic = "Barline Сироп премиальный 375 мл";
  const cardUrl = "https://www.ozon.ru/product/cable-101/";
  const b = boundary({ skuFromUrl: true, cards: { "101": { title: generic, properties: [] }, "102": { title: generic, properties: [] } }, unrecognizedCards: failure === "unrecognized" ? [cardUrl] : [], pauseCard: failure === "pause" ? cardUrl : undefined });
  await withPublic(async () => {
    const result = await runShopping(b.tool, syrup);
    expect(openedSkus(b.events)).toEqual(["101"]);
    expect(result.coverage[0]?.checkedCards).toBe(1);
    if (failure === "pause") {
      expect(result.state).toBe("paused");
      b.clear();
      const resumed = await resumeShopping(b.tool, "continue");
      expect(resumed?.state).toBe("complete");
      expect(resumed?.coverage[0]?.checkedCards).toBe(2);
      expect(openedSkus(b.events)).toEqual(["101", "102"]);
    } else expect(result.coverage[0]?.status).toBe("unrecognized");
  }, 0, false, { search: text => ({ items: text === syrup.text ? [{ sku: "101", title: generic }, { sku: "102", title: generic }] : [] }) });
});
test("пять потенциально точных товаров не вытесняются альтернативой", async () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ sku: String(101 + i), title: "Barline Сироп Ваниль" }));
  const b = boundary({ skuFromUrl: true, cards: Object.fromEntries(items.map(item => [item.sku, { title: packSyrup, properties: [] }])) });
  const searches: string[] = [];
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { search: text => { searches.push(text); return { items: [...items, { sku: "200", title: packSyrup }], next: true }; } });
  expect(result.coverage[0]).toMatchObject({ checkedCards: 5, limited: true, expanded: false });
  expect(openedSkus(b.events)).toEqual(["101", "102", "103", "104", "105"]);
  expect(searches).toEqual(["сироп Barline Ваниль 375 мл"]);
  expect(result.comparison.alternatives).toHaveLength(5);
});
for (const status of ["blocked", "unrecognized", "technical_error", "denied"] as const) test(`сбой исходного поиска запрещает расширение: ${status}`, async () => {
  const exactUrl = "https://www.ozon.ru/search/?text=%D1%81%D0%B8%D1%80%D0%BE%D0%BF+Barline+%D0%92%D0%B0%D0%BD%D0%B8%D0%BB%D1%8C+375+%D0%BC%D0%BB&page=1";
  const b = boundary({ search: () => ({ items: [] }), unrecognizedCards: [exactUrl] });
  if (status === "denied") b.tool.mcp__chrome_devtools_list_pages = async () => ({ details: { structuredContent: { errorCode: "PERMISSION_DENIED" } } });
  const searches: string[] = [];
  globalThis.fetch = (async input => {
    const url = String(input); searches.push(url);
    if (url.includes("market.yandex.ru")) return new Response('<noframes data-apiary="patch">' + JSON.stringify({ collections: { visibleSearchResult: { v: { total: 0 } } } }) + '</noframes>');
    if (status === "blocked") return new Response("Доступ запрещён", { status: 403 });
    if (status === "technical_error") throw new TypeError("Синтетический отказ транспорта");
    return new Response("{}");
  }) as typeof fetch;
  const result = await runShopping(b.tool, { ...syrup, sources: ["ozon", "yandex_market"] });
  expect(result.coverage.every(item => !item.expanded)).toBe(true);
  expect(result.coverage.map(item => item.pages)).toEqual(status === "denied" ? [1, 0] : [1, 1]);
  expect(result.coverage[0]?.status).toBe(status === "denied" ? "manual_check" : status);
  expect(result.comparison.available).toEqual([]);
  expect(openedSkus(b.events)).toEqual([]);
  expect(searches).toHaveLength(status === "denied" ? 1 : 2);
});
test("ошибка расширения не запускает чтения отложенных замен", async () => {
  const b = boundary({ skuFromUrl: true, cards: syrupCards([brandSyrup]) });
  const searches: string[] = [];
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { search: text => {
    searches.push(text);
    return text === syrup.text ? { items: [{ sku: "123", title: brandSyrup }], next: true } : { items: [], mode: "blocked" };
  } });
  expect(result.coverage[0]).toMatchObject({ pages: 2, status: "blocked", expanded: true, limited: true, checkedCards: 0 });
  expect(result.comparison.alternatives ?? []).toEqual([]);
  expect(openedSkus(b.events)).toEqual([]);
  expect(searches).toEqual(["сироп Barline Ваниль 375 мл", "сироп Ваниль"]);
});
test("точная очередь и сменившая классификацию карточка не читаются дважды", async () => {
  const b = boundary({ skuFromUrl: true, cards: syrupCards([packSyrup, brandSyrup]) });
  const searches: [string, number][] = [];
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { search: (text, page) => {
    searches.push([text, page]);
    return { items: [{ sku: "123", title: "Barline Сироп Ваниль" }, { sku: "124", title: brandSyrup }], next: true };
  } });
  expect(searches).toEqual([["сироп Barline Ваниль 375 мл", 1], ["сироп Barline Ваниль 375 мл", 2]]);
  expect(openedSkus(b.events)).toEqual(["123", "124"]);
  expect(result.coverage[0]).toMatchObject({ checkedCards: 2, expanded: false });
  expect(result.comparison.alternatives?.map(item => item.alternative?.kind)).toEqual(["pack", "brand"]);
});
test("только смена бренда проверяет найденный бренд до решения об расширении", async () => {
  const { result, searches, events } = await runSyrup([brandSyrup], [], { allowPack: false });
  expect(searches).toHaveLength(1);
  expect(result.comparison.alternatives?.[0]).toMatchObject({ status: "confirmed", alternative: { kind: "brand" } });
  expect(openedSkus(events)).toEqual(["123"]);
});
test("нераспознанная карточка не маскируется прочитанной и запрещает этап замен", async () => {
  const b = boundary({ skuFromUrl: true, cards: syrupCards([exactSyrup, packSyrup]), unrecognizedCards: ["https://www.ozon.ru/product/cable-124/"] });
  const searches: string[] = [];
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { search: text => {
    searches.push(text);
    return { items: [{ sku: "123", title: exactSyrup }, { sku: "124", title: "Barline Сироп Ваниль" }, { sku: "125", title: packSyrup }] };
  } });
  expect(result.coverage[0]).toMatchObject({ status: "unrecognized", checkedCards: 2, pages: 1, expanded: false });
  expect(result.comparison.available.map(item => item.offer.sku)).toEqual(["123"]);
  expect(result.comparison.offers.find(item => item.offer.sku === "124")).toMatchObject({ status: "insufficient_data", offer: { priceKopecks: null } });
  expect(result.coverage[0]?.reasons.join(" ")).toContain("unknown_card");
  expect(openedSkus(b.events)).toEqual(["123", "124"]);
  expect(searches).toHaveLength(1);
});
test("смена продавца не превращает прочитанную замену в доступную и не повторяет карточку", async () => {
  const b = boundary({ skuFromUrl: true, cards: { "123": { title: packSyrup, seller: "other", properties: [] } } });
  const searches: string[] = [];
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { search: text => {
    searches.push(text); return { items: [{ sku: "123", title: packSyrup, seller: "s" }] };
  } });
  expect(result.comparison.alternatives ?? []).toEqual([]);
  expect(result.comparison.offers[0]).toMatchObject({ status: "insufficient_data", offer: { city: null, priceKopecks: null } });
  expect(result.coverage[0]).toMatchObject({ status: "unrecognized", checkedCards: 1, pages: 1, expanded: false });
  expect(result.coverage[0]?.reasons.join(" ")).toContain("seller_changed");
  expect(openedSkus(b.events)).toEqual(["123"]);
  expect(searches).toEqual(["сироп Barline Ваниль 375 мл"]);
});
function syrupCards(titles: string[]) {
  return Object.fromEntries(titles.map((title, i) => [String(123 + i), { title, properties: [] }]));
}
async function runSyrup(first: string[], second: string[], options: { next?: boolean; city?: string; sameQuery?: boolean; allowPack?: boolean } = {}) {
  const titles = [...new Set([...first, ...second])];
  const searches: [string, number][] = [];
  const b = boundary({ skuFromUrl: true, cards: syrupCards(titles), city: options.city });
  let widerText = "сироп Ваниль";
  if (options.sameQuery) widerText = syrup.text!;
  else if (options.allowPack === false) widerText = "сироп Ваниль 375 мл";
  const result = await withPublic(() => runShopping(b.tool, { ...syrup, alternatives: { ...syrup.alternatives!, allowPack: options.allowPack ?? true, widerText } }), 0, false, { search: (text, page) => {
    searches.push([text, page]);
    return { items: (searches.length === 1 ? first : second).map(title => ({ sku: String(123 + titles.indexOf(title)), title })), next: searches.length === 1 && options.next };
  } });
  return { result, searches, events: b.events };
}
const packSyrup = "Barline Сироп Ваниль (Vanilla) 1л";
const exactSyrup = "Barline Сироп Ваниль 375 мл";
const brandSyrup = "Rioba Сироп Ваниль 375 мл";
test("Ozon открывает исследованную замену из названия и проверяет её собственный сертификат", async () => {
  const q: Query = { text: "кабель Example BX200", city: "Москва", sources: ["ozon"], selection: { kind: "product", models: ["Example BX200"] }, requirements: [], variantRequirements: direct.variantRequirements, alternatives: { kind: "coded", brand: "Example", category: "кабель", exactText: "кабель Example BX200", widerText: "кабель Acme C20", replacementModel: "Acme C20", allowPack: false, allowBrand: true } };
  const b = boundary({ skuFromUrl: true, cards: { "123": { title: "Кабель Acme C20" } } });
  const result = await withPublic(() => runShopping(b.tool, q), 0, false, { search: text => ({ items: text === q.text ? [] : [{ sku: "123", seller: "s", title: "Кабель Acme C20" }] }) });
  expect(result.state).toBe("complete");
  expect(openedSkus(b.events)).toEqual(["123"]);
  expect(result.comparison.available).toEqual([]);
  expect(result.comparison.alternatives?.[0]).toMatchObject({ status: "confirmed", offer: { model: "C20", manufacturer: "Acme" }, alternative: { kind: "brand" }, proof: { model: "C20", manufacturer: "Acme", status: "confirmed" } });
});
test("пустая выдача без пагинации допускает расширение", async () => {
  const { result, searches, events } = await runSyrup([], [packSyrup, brandSyrup, "Barline Сироп Карамель 375 мл"]);
  expect(searches).toEqual([["сироп Barline Ваниль 375 мл", 1], ["сироп Ваниль", 1]]);
  expect(result.coverage[0]).toMatchObject({ pages: 2, expanded: true, checkedCards: 2 });
  expect(result.comparison.alternatives?.map(item => item.alternative?.kind)).toEqual(["pack", "brand"]);
  expect(openedSkus(events)).toEqual(["123", "124"]);
});
test("найденную фасовку вытесняет точный товар со второй страницы", async () => {
  const { result, searches, events } = await runSyrup([packSyrup], [exactSyrup], { next: true });
  expect(searches).toEqual([["сироп Barline Ваниль 375 мл", 1], ["сироп Barline Ваниль 375 мл", 2]]);
  expect(result.comparison.available[0]?.offer.title).toContain("375 мл");
  expect(result.comparison.alternatives ?? []).toEqual([]);
  expect(openedSkus(events)).toEqual(["123", "124"]);
});
test("точный товар расширенной страницы вытесняет замену бренда", async () => {
  const { result, searches, events } = await runSyrup([brandSyrup], [exactSyrup, packSyrup]);
  expect(searches).toHaveLength(2);
  expect(result.comparison.available[0]?.offer.title).toContain("375 мл");
  expect(result.comparison.alternatives ?? []).toEqual([]);
  expect(openedSkus(events)).toEqual(["124"]);
});
test("подтвержденная приоритетная замена без пагинации не расширяется", async () => {
  const { result, searches, events } = await runSyrup([packSyrup], []);
  expect(searches).toHaveLength(1);
  expect(result.comparison.alternatives?.[0]).toMatchObject({ status: "confirmed", alternative: { kind: "pack" } });
  expect(openedSkus(events)).toEqual(["123"]);
});
test("повтор варианта и тождественный запрос не читаются снова", async () => {
  const { result, searches, events } = await runSyrup([packSyrup], [packSyrup, brandSyrup], { next: true, sameQuery: true });
  expect(searches).toEqual([["сироп Barline Ваниль 375 мл", 1], ["сироп Barline Ваниль 375 мл", 2]]);
  expect(openedSkus(events)).toEqual(["123", "124"]);
  expect(result.coverage[0]).toMatchObject({ checkedCards: 2, expanded: false });
});
test("Barline 1л без города остается наблюдением прочитанной карточки", async () => {
  const { result, searches, events } = await runSyrup([packSyrup], [], { city: "" });
  expect(result.comparison.alternatives?.[0]).toMatchObject({ status: "insufficient_data", offer: { title: packSyrup, city: null, priceKopecks: 100000 } });
  expect(result.coverage[0]).toMatchObject({ pages: 2, checkedCards: 1, expanded: true });
  expect(searches).toHaveLength(2);
  expect(openedSkus(events)).toEqual(["123"]);
});
for (const decision of ["continue", "cancel", "lost"] as const) test(`капча расширения сохраняет карточки и общий бюджет: ${decision}`, async () => {
  const searches: [string, number][] = [];
  const search: SearchPages = text => ({ items: [{ sku: text === syrup.text ? "123" : "124", title: text === syrup.text ? brandSyrup : packSyrup }] });
  const b = boundary({ skuFromUrl: true, cards: syrupCards([brandSyrup, packSyrup]), search, pauseCard: "https://www.ozon.ru/search/?text=%D1%81%D0%B8%D1%80%D0%BE%D0%BF+%D0%92%D0%B0%D0%BD%D0%B8%D0%BB%D1%8C&page=1" });
  await withPublic(async () => {
    const paused = await runShopping(b.tool, syrup);
    expect(paused.state).toBe("paused");
    const before = [...b.events];
    if (decision === "lost") b.pages.clear();
    b.clear();
    const resumed = await resumeShopping(b.tool, decision === "cancel" ? "cancel" : "continue");
    if (decision === "continue") {
      expect(resumed?.coverage[0]).toMatchObject({ pages: 2, checkedCards: 2, expanded: true });
      expect(openedSkus(b.events)).toEqual(["124", "123"]);
    } else {
      expect(resumed?.state).toBe("stopped");
      expect(resumed?.stop?.reason).toBe(decision === "cancel" ? "cancelled" : "target_lost");
      expect(openedSkus(b.events)).toEqual(openedSkus(before));
    }
    expect(searches).toEqual([["сироп Barline Ваниль 375 мл", 1], ["сироп Ваниль", 1]]);
  }, 0, false, { search: (text, page) => { searches.push([text, page]); return { ...search(text, page), mode: text === syrup.text ? undefined : "render" }; } });
});
for (const decision of ["continue", "cancel"] as const) test(`пауза расширения сохраняет прочитанные наблюдения, дедупликацию и пять карточек: ${decision}`, async () => {
  const first = ["101", "102"].map(sku => ({ sku, title: packSyrup }));
  const expanded = ["101", "102", "103", "104", "105", "106"].map(sku => ({ sku, title: packSyrup }));
  const search: SearchPages = text => ({ items: text === syrup.text ? first : expanded });
  const cards = Object.fromEntries(expanded.map(item => [item.sku, { title: packSyrup, properties: [] }]));
  const searches: [string, number][] = [];
  const b = boundary({ skuFromUrl: true, city: "", cards, search, pauseCard: "https://www.ozon.ru/search/?text=%D1%81%D0%B8%D1%80%D0%BE%D0%BF+%D0%92%D0%B0%D0%BD%D0%B8%D0%BB%D1%8C&page=1" });
  await withPublic(async () => {
    const paused = await runShopping(b.tool, syrup);
    expect(paused.state).toBe("paused");
    expect(paused.coverage[0]).toMatchObject({ pages: 2, checkedCards: 2, expanded: true });
    expect(openedSkus(b.events)).toEqual(["101", "102"]);
    expect(paused.comparison.offers.map(item => [item.offer.sku, item.status, item.offer.city, item.offer.priceKopecks])).toEqual([["101", "insufficient_data", null, 100000], ["102", "insufficient_data", null, 100000]]);
    const before = [...b.events];
    b.clear();
    const resumed = await resumeShopping(b.tool, decision);
    expect(resumed?.comparison.offers.slice(0, 2)).toEqual(paused.comparison.offers);
    expect(resumed?.comparison.available).toEqual([]);
    if (decision === "continue") {
      expect(resumed?.state).toBe("complete");
      expect(resumed?.coverage[0]).toMatchObject({ pages: 2, checkedCards: 5, expanded: true, limited: true });
      expect(openedSkus(b.events)).toEqual(["101", "102", "103", "104", "105"]);
      expect(resumed?.comparison.alternatives?.map(item => [item.offer.sku, item.status])).toEqual([["101", "insufficient_data"], ["102", "insufficient_data"], ["103", "insufficient_data"], ["104", "insufficient_data"], ["105", "insufficient_data"]]);
    } else {
      expect(resumed?.stop?.reason).toBe("cancelled");
      expect(resumed?.coverage[0]).toMatchObject({ pages: 2, checkedCards: 2, expanded: true });
      expect(b.events).toEqual(before);
      expect(resumed?.comparison.alternatives?.map(item => item.offer.sku)).toEqual(["101", "102"]);
    }
    expect(searches).toEqual([["сироп Barline Ваниль 375 мл", 1], ["сироп Ваниль", 1]]);
  }, 0, false, { search: (text, page) => { searches.push([text, page]); return { ...search(text, page), mode: text === syrup.text ? undefined : "render" }; } });
});
test("бренд-фильтр сохраняет охват и не подтверждает другую марку", async () => {
  const q: Query = { text: "сироп Acme", city: "Москва", sources: ["ozon"], requirements: [{ field: "Бренд", value: "Acme" }] };
  const search: SearchPages = (_text, page) => ({ items: Array.from({ length: page === 1 ? 2 : 4 }, (_, index) => ({ sku: String((page === 1 ? 701 : 703) + index), title: "сироп Acme" })), next: true, mode: "render" });
  const cards = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [String(701 + index), { title: "сироп Other", properties: [["Бренд", "Other"]] }]));
  const requests: string[] = [];
  const b = boundary({ search, cards, skuFromUrl: true, landing: url => {
    if (url.pathname === "/search/" && url.searchParams.get("page") === "1") return "https://www.ozon.ru/search/?text=сироп+Acme&from_global=true&deny_category_prediction=true&brand_was_predicted=true&brand=123";
    return url.href;
  } });
  const result = await withPublic(() => runShopping(b.tool, q), 0, false, { search, requests });
  expect(result.state).toBe("complete");
  expect(result.coverage[0]).toMatchObject({ pages: 2, checkedCards: 5, limited: true });
  expect(result.coverage[0]?.reasons).toContain("Ozon сузил выдачу по бренду, совпадение проверяется по карточке");
  expect(result.comparison.available).toEqual([]);
  expect(result.comparison.offers.every(item => item.status === "rejected")).toBe(true);
  expect(requests).toHaveLength(2);
  expect(requests.join(" ")).not.toContain("brand");
  expect(JSON.stringify(result)).not.toContain("brand=123");
});
test("продолжение капчи бренд-профиля возвращается в адаптер с оговоркой", async () => {
  const q: Query = { text: "сироп Acme", city: "Москва", sources: ["ozon"], requirements: [{ field: "Бренд", value: "Acme" }] };
  const landing = "https://www.ozon.ru/search/?text=сироп+Acme&from_global=true&deny_category_prediction=true&brand_was_predicted=true&brand=123";
  const search: SearchPages = () => ({ items: [], mode: "render" });
  const b = boundary({ search, pauseCard: new URL(landing).href, landing: () => landing });
  const requests: string[] = [];
  await withPublic(async () => {
    const paused = await runShopping(b.tool, q);
    expect(paused.state).toBe("paused");
    expect(b.pages.size).toBe(1);
    b.clear();
    const result = await resumeShopping(b.tool, "continue");
    expect(result?.state).toBe("complete");
    expect(result?.coverage[0]?.reasons.filter(reason => reason === "Ozon сузил выдачу по бренду, совпадение проверяется по карточке")).toHaveLength(1);
    expect(b.events.filter(event => event === "new_page")).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("brand=123");
  }, 0, false, { requests, search });
  expect(requests).toHaveLength(1);
});
for (const filtered of [false, true]) test(`расширение сравнивает фактический text, фильтр=${filtered}`, async () => {
  const searches: string[] = [];
  const search: SearchPages = () => ({ items: [], mode: "render" });
  const q: Query = { ...syrup, requirements: [...syrup.requirements, { field: "Бренд", value: "Barline" }] };
  const b = boundary({ search, landing: url => {
    if (url.searchParams.get("text") === syrup.text) return url.href;
    if (filtered) return `https://www.ozon.ru/search/?text=${encodeURIComponent(url.searchParams.get("text")!)}&from_global=true&deny_category_prediction=true&brand_was_predicted=true&brand=123`;
    return `https://www.ozon.ru/search/?text=${encodeURIComponent(syrup.text!)}&from_global=true`;
  } });
  const result = await withPublic(() => runShopping(b.tool, q), 0, false, { search: (text, page) => { searches.push(text); return search(text, page); } });
  expect(result.state).toBe("stopped");
  if (!filtered) expect(result.stop?.evidence.some(item => item.value === "text_changed")).toBe(true);
  expect(searches).toEqual([syrup.text!, syrup.alternatives!.widerText]);
  expect(openedSkus(b.events)).toEqual([]);
});
test("отказ точного бренд-профиля не запускает расширение", async () => {
  const requests: string[] = [];
  const search: SearchPages = () => ({ items: [], mode: "render" });
  const b = boundary({ search, landing: url => url.href + "&brand=123" });
  const result = await withPublic(() => runShopping(b.tool, syrup), 0, false, { requests, search });
  expect(result.state).toBe("stopped");
  expect(requests).toHaveLength(1);
  expect(openedSkus(b.events)).toEqual([]);
});
function openedSkus(events: string[]) {
  return events.flatMap(event => /^https:\/\/www\.ozon\.ru\/product\//.test(event) ? [new URL(event).pathname.match(/(\d+)\/$/)![1]] : []);
}
test("две модели делят две страницы и пять карточек без вытеснения второго финалиста", async () => {
  const b = boundary({ skuFromUrl: true, cards: selectedCards });
  const searches: [string, number][] = [];
  const result = await withPublic(() => runShopping(b.tool, selectedQuery), 0, false, { search: (text, page) => {
    searches.push([text, page]);
    expect(openedSkus(b.events)).toEqual([]);
    return { items: text === "Acme C20" ? firstModelItems : [secondModelItem], next: true };
  } });
  expect(searches).toEqual([["Acme C20", 1], ["Acme C25", 1]]);
  expect(result.coverage[0]).toMatchObject({ pages: 2, candidates: 6, checkedCards: 5, limited: true });
  expect(result.comparison.available.map(item => item.offer.sku)).toEqual(["123", "128", "124", "125", "126"]);
  expect(openedSkus(b.events)).toEqual(["123", "128", "124", "125", "126"]);
});
test("одна модель пропускает запчасти и проверяет товар со второй страницы", async () => {
  const b = boundary({ skuFromUrl: true, cards: selectedCards });
  const searches: [string, number][] = [];
  const result = await withPublic(() => runShopping(b.tool, { ...selectedQuery, selection: { kind: "product", models: ["Acme C25"] } }), 0, false, { search: (text, page) => {
    searches.push([text, page]);
    return { items: page === 1 ? firstModelItems.map(item => ({ ...item, title: "Нож для Acme C25" })) : [secondModelItem], next: page === 1 };
  } });
  expect(searches).toEqual([["Acme C25", 1], ["Acme C25", 2]]);
  expect(result.coverage[0]).toMatchObject({ pages: 2, candidates: 6, checkedCards: 1, limited: false });
  expect(openedSkus(b.events)).toEqual(["128"]);
  expect(result.coverage[0]?.reasons.join(" ")).toMatch(/аксессуар|запчаст|комплектующ/iu);
});
for (const duplicate of [false, true]) test(`пустая первая модель не отменяет вторую, дубликат=${duplicate}`, async () => {
  const b = boundary({ skuFromUrl: true, cards: selectedCards });
  const result = await withPublic(() => runShopping(b.tool, selectedQuery), 0, false, { search: text => ({ items: text === "Acme C20" && !duplicate ? [] : [secondModelItem] }) });
  expect(result.coverage[0]).toMatchObject({ pages: 2, checkedCards: 1, limited: false, status: "candidates" });
  expect(result.comparison.available.map(item => item.offer.sku)).toEqual(["128"]);
  expect(openedSkus(b.events)).toEqual(["128"]);
  if (duplicate) expect(result.coverage[0]?.reasons.join(" ")).toMatch(/повтор|дубликат/iu);
});
for (const decision of ["continue", "cancel"] as const) test(`пауза до второй выдачи сохраняет первую без повторов: ${decision}`, async () => {
  const searches: [string, number][] = [];
  const search: SearchPages = text => ({ items: text === "Acme C20" ? firstModelItems : [secondModelItem] });
  const secondUrl = "https://www.ozon.ru/search/?text=Acme+C25&page=1";
  const b = boundary({ skuFromUrl: true, cards: selectedCards, search, pauseCard: secondUrl });
  await withPublic(async () => {
    const paused = await runShopping(b.tool, selectedQuery);
    expect(paused.state).toBe("paused");
    expect(paused.coverage[0]).toMatchObject({ candidates: 5, checkedCards: 0 });
    const beforeDecision = [...b.events];
    expect((await runShopping(b.tool, selectedQuery)).state).toBe("paused");
    expect(b.events).toEqual(beforeDecision);
    if (decision === "continue") b.clear();
    const resumed = await resumeShopping(b.tool, decision);
    if (decision === "cancel") {
      expect(resumed?.stop?.reason).toBe("cancelled");
      expect(b.events).toEqual(beforeDecision);
    } else {
      expect(resumed?.state).toBe("complete");
      expect(resumed?.coverage[0]).toMatchObject({ pages: 2, checkedCards: 5 });
      expect(resumed?.comparison.available.map(item => item.offer.sku)).toEqual(["123", "128", "124", "125", "126"]);
    }
    expect(searches).toEqual([["Acme C20", 1], ["Acme C25", 1]]);
  }, 0, false, { search: (text, page) => { searches.push([text, page]); return { ...search(text, page), mode: text === "Acme C25" ? "render" : undefined }; } });
});
test("пустая выдача после продолжения восстанавливает статус накопленных нерелевантных кандидатов", async () => {
  const searches: [string, number][] = [];
  const search: SearchPages = text => ({ items: text === "Acme C20" ? [{ sku: "123", title: "Нож для Acme C20" }] : [] });
  const b = boundary({ search, pauseCard: "https://www.ozon.ru/search/?text=Acme+C25&page=1" });
  await withPublic(async () => {
    const paused = await runShopping(b.tool, selectedQuery);
    expect(paused.state).toBe("paused");
    expect(paused.coverage[0]).toMatchObject({ status: "manual_check", candidates: 1, checkedCards: 0 });
    b.clear();
    const resumed = await resumeShopping(b.tool, "continue");
    expect(resumed?.state).toBe("complete");
    expect(resumed?.coverage[0]).toMatchObject({ status: "candidates", pages: 2, candidates: 1, checkedCards: 0, limited: false });
    expect(resumed?.coverage[0]?.reasons.join(" ")).toMatch(/аксессуар|запчаст/iu);
    expect(resumed?.comparison.offers).toEqual([]);
    expect(openedSkus(b.events)).toEqual([]);
    expect(searches).toEqual([["Acme C20", 1], ["Acme C25", 1]]);
  }, 0, false, { search: (text, page) => { searches.push([text, page]); return { ...search(text, page), mode: text === "Acme C25" ? "render" : undefined }; } });
});
test("пустой список моделей сохраняет исходный текст и отсекает длинный вариант до карточек", async () => {
  const b = boundary({ skuFromUrl: true });
  const searches: [string, number][] = [];
  const result = await withPublic(() => runShopping(b.tool, { ...selectedQuery, selection: { kind: "product", models: [] }, variantRequirements: direct.variantRequirements }), 0, false, { search: (text, page) => {
    searches.push([text, page]);
    return { items: [{ sku: "123", title: "Acme C20 20 cm USB4" }, { sku: "124", title: "Acme C20 0,5 м USB4" }] };
  } });
  expect(searches).toEqual([["кабель", 1]]);
  expect(result.coverage[0]).toMatchObject({ candidates: 2, checkedCards: 1, limited: false });
  expect(openedSkus(b.events)).toEqual(["123"]);
  expect(result.comparison.available[0]?.proof?.status).toBe("confirmed");
  expect(result.coverage[0]?.reasons.join(" ")).toMatch(/вариант/iu);
});
for (const mismatch of ["model", "seller", "sku"] as const) test(`selection повторно проверяет карточку: ${mismatch}`, async () => {
  const cards = { "123": { title: "Acme C20", model: "C20", seller: "s" } };
  if (mismatch === "model") cards["123"] = { title: "Acme C30", model: "C30", seller: "s" };
  if (mismatch === "seller") cards["123"].seller = "other";
  const b = boundary({ skuFromUrl: true, cards, sku: mismatch === "sku" ? "124" : undefined });
  const result = await withPublic(() => runShopping(b.tool, selectedQuery), 0, false, { search: text => ({ items: text === "Acme C20" ? [{ sku: "123", title: "Acme C20" }] : [] }) });
  expect(result.coverage[0]?.checkedCards).toBe(1);
  expect(result.comparison.available).toEqual([]);
  expect(result.comparison.offers[0]?.status).toBe(mismatch === "model" ? "rejected" : "insufficient_data");
});
test("блокировка второй выдачи не открывает накопленные карточки", async () => {
  const b = boundary({ skuFromUrl: true, cards: selectedCards });
  const result = await withPublic(() => runShopping(b.tool, selectedQuery), 0, false, { search: text => text === "Acme C20" ? { items: firstModelItems } : { items: [], mode: "blocked" } });
  expect(result.coverage[0]).toMatchObject({ status: "blocked", candidates: 5, checkedCards: 0 });
  expect(openedSkus(b.events)).toEqual([]);
});
test("полностью нерелевантная выдача не называется пустым каталогом", async () => {
  const b = boundary();
  const result = await withPublic(() => runShopping(b.tool, selectedQuery), 0, false, { search: () => ({ items: [{ sku: "123", title: "Нож для Acme C20" }, { sku: "124", title: "Книга о жизни [Цифровая книга]" }, { sku: "125", title: "Кружка 1 шт" }, { sku: "126", title: "Swanson Kids Multivitamin Gummies" }] }) });
  expect(result.coverage[0]).toMatchObject({ status: "candidates", checkedCards: 0, limited: false });
  expect(result.coverage[0]?.reasons.join(" ")).toMatch(/аксессуар|запчаст/iu);
  expect(b.events).toEqual([]);
});
for (const invalid of [
  { ...direct, selection: { kind: "product", models: [] } },
  ...[null, undefined, {}, { kind: "product", models: ["Acme C20", "Acme C20"] }, { kind: "product", models: ["https://example.org"] }, { kind: "other", models: [] }, { kind: "product", models: ["a", "b", "c"] }].map(selection => ({ ...query, selection })),
]) test(`selection отклоняется до HTTP и браузера: ${JSON.stringify(invalid.selection)}`, async () => {
  const b = boundary();
  const requests: string[] = [];
  const result = await withPublic(() => runShopping(b.tool, invalid as Query), 0, false, { requests });
  expect(result.stop?.reason).toBe("unsupported");
  expect(requests).toEqual([]);
  expect(b.events).toEqual([]);
});
for (const options of [{ seller: null }, { city: "Казань" }]) test(`не ранжирует неполные условия ${JSON.stringify(options)}`, async () => {
  const result = await runShopping(boundary(options).tool, direct);
  expect(result.comparison.offers.length).toBe(1);
  expect(result.comparison.available).toEqual([]);
});
