import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Query, Tool } from "../src/types.ts";
import { runShopping, resumeShopping } from "../src/runtime.ts";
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
function dnsDocument() {
  const guid = "12345678-abcd-1234-9876-0000000d5820";
  const cityId = "11111111-2222-3333-4444-555555555555";
  const node = (value: string) => ({ textContent: value, nodeType: 1, childNodes: [{ nodeType: 3, textContent: value }], matches: () => false, closest: () => null });
  const specs = [["Вариант", "20 cm"], ["Артикул производителя", "C20"], ["Модель", "C20"], ["Производитель", "Acme"]].map(([field, value]) => ({ closest: () => null, querySelector: (selector: string) => node(selector.includes("spec-title") ? field : value) }));
  const stock = node(JSON.stringify({ productId: guid, cityId, shops: [{ id: "a", title: "Магазин A", cityId, showcases: [{ productId: guid, count: 1 }] }], avail: { products: [{ productId: guid, branches: [{ branchId: "a", maxCount: 1, when: "now" }] }] }, data: { groups: [{ points: [{ label: "Неделя 1", priceNum: 900 }] }] } }));
  const root = {
    closest: () => null,
    getAttribute: () => guid,
    querySelectorAll: (selector: string): unknown[] => {
      if (selector.includes("spec")) return specs;
      if (selector.startsWith("script")) return [stock];
      if (selector.includes("title")) return [node("Кабель C20")];
      if (selector.includes("code")) return [node("Код товара: 1234567")];
      if (selector.includes("price")) return [node("1000 ₽")];
      if (selector === ".available") return [node("В наличии")];
      if (selector === "button.buy-btn") return [{ ...node("Купить"), getClientRects: () => [{ width: 100, height: 20 }] }];
      return [];
    },
  };
  return {
    querySelector: (selector: string) => selector === '[data-city-name]' ? { getAttribute: (name: string) => name === "data-city-id" ? cityId : "Москва" } : null,
    querySelectorAll: (selector: string) => selector === '[data-product-card]' ? [root] : [],
  };
}
function boundary(options: { captcha?: boolean; city?: string; seller?: string | null; dnsCard?: boolean; pauseCard?: string; sku?: string; skuFromUrl?: boolean; unrecognizedCards?: readonly string[]; omit?: readonly string[]; speed?: string; jsonChallenge?: string; color?: boolean } = {}) {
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
    if (name === "new_page") { pages.set(++id, String(args.url)); data.createdPage = { id, targetId: `t${id}` }; events.push(String(args.url)); }
    if (name === "take_snapshot") data.snapshot = { role: "RootWebArea", id: "doc", url: pages.get(Number(args.pageId)) };
    if (name === "close_page") pages.delete(Number(args.pageId));
    if (name === "evaluate_script") {
      expect(args.dialogAction).toBe("dismiss");
      expect(args.args).toBeUndefined();
      expect(args.sourcePath).toBeUndefined();
      const location = new URL(pages.get(Number(args.pageId))!);
      const properties = [["Цвет товара", options.color ? "Чёрный" : "Белый"], ["Модель", "C20"], ["Производитель", "Acme"], ["Артикул производителя", "C20"], ["Длина", "20 cm"], ["Стандарт USB", "USB4"], ["Скорость передачи данных", options.speed ?? "40 Gbps"], ["Разъем 1", "USB-C штекер"], ["Разъем 2", "USB-C штекер"]].filter(([name]) => !options.omit?.includes(name)).map(([name, value]) => ({ name, values: [value] }));
      const sku = options.sku ?? (options.skuFromUrl ? location.pathname.match(/(\d+)\/$/)?.[1] : "123");
      const widgetStates = {
        "webProductHeading-1": { sku, title: "Acme C20", seller: options.seller === null ? {} : { sellerId: options.seller ?? "s" } },
        "webSale-1": { offer: { offerId: "o", isAvailable: true }, cellTrackingInfo: { product: { sku } } },
        "webPrice-1": { price: "1000 ₽", isAvailable: true },
        "webShortCharacteristics-1": { characteristics: properties },
      };
      const document = options.dnsCard && location.origin === "https://www.dns-shop.ru" ? dnsDocument() : {
        querySelector: (selector: string) => {
          if ((captcha || location.href === options.pauseCard) && selector.includes("captcha")) return {};
          if (selector === '[data-role="items-count"]') return { textContent: "Ничего не найдено", closest: () => null };
          return null;
        },
        querySelectorAll: (selector: string) => {
          if ((captcha || location.href === options.pauseCard) && selector.includes("captcha")) return [{ matches: () => false, closest: () => null, getClientRects: () => [{ width: 100, height: 20 }], querySelectorAll: () => [], parentElement: null }];
          if (selector.split(",").some(part => part.trim() === '[data-role="items-count"]')) return [{ textContent: "Ничего не найдено", closest: () => null, matches: (selector: string) => selector === '[data-role="items-count"]' }];
          if (selector === 'script[type="application/json"]') return [{ textContent: JSON.stringify({ widgetStates: options.unrecognizedCards?.includes(location.href) ? {} : widgetStates, error: options.jsonChallenge, location: { current: { city: options.city ?? "Москва" } } }) }];
          if (selector.includes("webAddToCart")) return [{ innerText: "В корзину", getClientRects: () => [{}], closest: () => null, parentElement: null }];
          return [];
        },
      };
      const fetch = async () => new Response(JSON.stringify([{ name: "Acme C20 cable 20 cm", device_tid: "42", device_company_view_field: "Acme", global_pass_date: "2026-12-01", field_usb_model_part_number: "C20", speed: "40 Gbps", Device_Features: "USB4", device_marketing_info: "Length 20 cm" }]));
      const DOMParser = class { parseFromString(value: string) { return { body: { textContent: value } }; } };
      const payload = await Function("document", "location", "window", "fetch", "DOMParser", "getComputedStyle", `return (${args.function})()`)(document, location, { getComputedStyle: () => ({}) }, fetch, DOMParser, () => ({}));
      rawContent = [{ type: "text", text: "Script ran on page and returned:\n```json\n" + JSON.stringify(payload) + "\n```" }];
    }
    return { details: { structuredContent: data, rawContent } };
  }]));
  return { tool, events, pages, clear: () => { captcha = false; } };
}
async function withPublic<T>(fn: () => Promise<T>, count = 0, next = false, options: { seller?: string; emptySecond?: boolean; requests?: string[] } = {}): Promise<T> {
  const saved = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    options.requests?.push(url);
    if (url.includes("market.yandex.ru")) return new Response('<noframes data-apiary="patch">' + JSON.stringify({ collections: { visibleSearchResult: { v: { total: 0 } } } }) + '</noframes>');
    if (!url.startsWith("https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=")) throw new Error("Неожиданный синтетический HTTP-адрес");
    const inner = new URL(url).searchParams.get("url") ?? "";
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
    expect(result.stop).toMatchObject({ reason: "uncertain_outcome", evidence: [{ field: "browser_operation", value: `list_pages: ${code === "TOKEN_SECRET_FIXTURE" || code === undefined ? "unknown" : code}` }] });
    expect(result.coverage[0]?.status).toBe("technical_error");
    expect(result.coverage[1]?.pages ?? 0).toBe(0);
    expect(result.comparison.offers).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/secret-fixture|TOKEN_SECRET/);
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
  expect(result.stop).toMatchObject({ reason, evidence: [{ value: `list_pages: ${code}` }] });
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
for (const options of [{ seller: null }, { city: "Казань" }]) test(`не ранжирует неполные условия ${JSON.stringify(options)}`, async () => {
  const result = await runShopping(boundary(options).tool, direct);
  expect(result.comparison.offers.length).toBe(1);
  expect(result.comparison.available).toEqual([]);
});
