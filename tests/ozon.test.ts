import { describe, expect, test } from "bun:test";
import { readPage } from "../src/browser.ts";
import { readAddress } from "../src/http.ts";
import { verify } from "../src/verify.ts";
import type { Query, ReadFailure, ShoppingIO, Tool } from "../src/types.ts";

// Проверяем загрузку нового модуля отдельно от предметных ожиданий
const moduleFile = Bun.file(new URL("../src/sources/ozon.ts", import.meta.url));
expect(await moduleFile.exists(), "Ozon должен предоставлять загружаемый поведенческий контракт").toBe(true);
const { searchOzon, readOzonCard } = await import("../src/sources/ozon.ts");
const query: Query = { text: "Кабель USB4", city: "Казань", requirements: [] };
const url = "https://www.ozon.ru/product/cable-123/";
const ref = { source: "ozon" as const, url, city: "Казань", sku: "123", sellerId: "77", variant: "0.25 м" };
const tile = (sku = "123", cardOnly = false) => ({
  sku, action: { link: `/product/cable-${sku}/?seller=77&tracking=discard` }, sellerId: "77",
  mainState: [
    { type: "textDS", id: "name", textDS: { text: "Кабель USB4" } },
    { type: "priceV2", priceV2: { priceStyle: { styleType: cardOnly ? "CARD_PRICE" : "DEFAULT" }, price: [
      { text: "1 200 ₽", textStyle: cardOnly ? "CARD_PRICE" : "PRICE" },
      { text: "1 900 ₽", textStyle: "ORIGINAL_PRICE" },
    ] } },
  ],
});
const search = (items: unknown[] = [tile()], nextPage?: string) => ({ widgetStates: {
  "tileGridDesktop-1": JSON.stringify({ items }),
  ...(nextPage ? { "megaPaginator-1": JSON.stringify({ nextPage }) } : {}),
} });
const card = (sku = "123", seller = "77", price: unknown = "1 300 ₽") => ({ widgetStates: {
  "webProductHeading-1": JSON.stringify({ title: "Кабель USB4", sku, seller: { sellerId: seller } }),
  "webPrice-1": JSON.stringify({ price, cardPrice: "1 100 ₽", originalPrice: "2 000 ₽", isAvailable: true }),
  "webShortCharacteristics-1": JSON.stringify({ characteristics: [
    { name: "Длина", values: [{ text: "0.25 м" }] },
    { name: "Артикул производителя", values: [{ text: "CBL-25" }] },
  ] }),
} });

// Только границы HTTP и нативного инструмента заменены синтетическими ответами
function fixture(body: unknown, pageBody: unknown = card()) {
  const calls = { http: [] as string[], page: [] as string[], scripts: [] as string[], closes: 0 };
  let active = url;
  let created = false;
  let originReads = 0;
  let drift = false;
  let blocked: string | null = null;
  let dom = false;
  let mixed = false;
  let renderedWidgets: Record<string, unknown> | undefined;
  let controls: { label: string; disabled?: boolean; hidden?: boolean }[] = [];
  const tools = ["get_server_version", "list_pages", "new_page", "close_page", "take_snapshot", "evaluate_script"];
  const meta = { generation: "g", structured: true, background: true, tools: tools.map(n => `mcp__chrome_devtools_${n}`) };
  const pack = (data: object, rawContent?: string) => ({ details: { structuredContent: { agentBrowser: meta, ...data }, rawContent } });
  const tool: Tool = {};
  for (const name of tools) tool[`mcp__chrome_devtools_${name}`] = async args => {
    if (name === "get_server_version") return pack({ upstreamVersion: "1.0.0", sourceCommit: "a".repeat(40), pluginVersion: `1.0.0-y.${"a".repeat(7)}`, buildKind: "release" });
    if (name === "new_page") { active = String(args.url); created = true; calls.page.push(active); return pack({ createdPage: { id: 1, targetId: "t" } }); }
    if (name === "list_pages") return pack({ pages: created ? [{ id: 1, targetId: "t", url: active, ownership: { state: "self" } }] : [] });
    if (name === "take_snapshot") return pack({ snapshot: { id: "doc", role: "RootWebArea", url: active } });
    if (name === "close_page") { calls.closes++; return pack({}); }
    const script = String(args.function);
    calls.scripts.push(script);
    const location = { get origin() { originReads++; return drift && originReads > 1 ? "https://other.example" : "https://www.ozon.ru"; }, href: active, pathname: new URL(active).pathname };
    const document = {
      querySelector(selector: string) { return blocked && selector.includes(blocked) ? {} : null; },
      querySelectorAll(selector: string) {
        if (selector === '[data-widget="webAddToCart"] button, [data-widget="webAddToCart"] [role="button"]') return controls.map(control => ({
          innerText: control.label, textContent: control.label, parentElement: null,
          getClientRects: () => control.hidden ? [] : [{}],
          closest: (selector: string) => (selector.includes(':disabled') && control.disabled) || (selector.includes('[hidden]') && control.hidden) ? {} : null,
        }));
        if (selector === 'script[type="application/json"]') return dom && !mixed ? [] : (Array.isArray(pageBody) ? pageBody : [pageBody]).map(body => ({ textContent: JSON.stringify(body) }));
        if (selector === "[data-state]") {
          const widgets = renderedWidgets ?? (pageBody && typeof pageBody === "object" && "widgetStates" in pageBody ? pageBody.widgetStates : {});
          return dom && widgets && typeof widgets === "object" ? Object.entries(widgets).map(([key, value]) => ({ id: key, getAttribute: () => typeof value === "string" ? value : JSON.stringify(value) })) : [];
        }
        return [];
      },
    };
    const output = new Function("document", "location", "window", `return (${script})()`)(document, location, { getComputedStyle: () => ({ visibility: "visible", display: "block", opacity: "1" }) });
    return pack({}, `Script ran on page and returned:\n\`\`\`json\n${JSON.stringify(output)}\n\`\`\``);
  };
  const io: ShoppingIO = {
    async readPublic(request) {
      expect(readAddress(request), "Адаптер должен строить разрешённые адреса").not.toBeNull();
      calls.http.push(request.url);
      if (body && typeof body === "object" && "status" in body && body.status === "blocked" && "reason" in body && typeof body.reason === "string") return { status: "blocked", reason: body.reason } satisfies ReadFailure;
      return { status: "ok", body: typeof body === "string" ? body : JSON.stringify(body), url: request.url, checkedAt: "2027-01-01T00:00:00.000Z" };
    },
    readPage(request) { return readPage(tool, request); },
    async resumePage() { throw new Error("Не запрашивалось"); },
  };
  return { io, calls, setDrift: () => { drift = true; }, setBlock: (value: string) => { blocked = value; }, useDom: () => { dom = true; }, useMixed: (widgets?: Record<string, unknown>) => { dom = true; mixed = true; renderedWidgets = widgets; }, setControls: (value: typeof controls) => { controls = value; } };
}

describe("Ozon", () => {
  test("технические характеристики проходят настоящий verify без сертификации", async () => {
    const payload = card();
    payload.widgetStates["webShortCharacteristics-1"] = JSON.stringify({ characteristics: [
      { name: "Длина кабеля", values: [{ text: "0.25 м" }] },
      { name: "Стандарт USB", values: [{ text: "USB4" }] },
      { name: "Скорость передачи данных", values: [{ text: "40 Гбит/с" }] },
      { name: "Разъем 1", values: [{ text: "USB-C штекер" }] },
      { name: "Разъем 2", values: [{ text: "USB-C штекер" }] },
    ] });
    const f = fixture({}, { ...payload, location: { current: { city: "Казань" } } });
    f.setControls([{ label: "В корзину" }]);
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const checked = verify({ ...query, variantRequirements: { lengthMm: { min: 200, max: 250 }, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"] } }, result.offer, result.offer, null);
    expect(checked.offer.variantDetails).toMatchObject({ lengthMm: 250, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"] });
    expect(result.offer.orderable).toBe(true);
    expect(result.offer.evidence.filter(item => ["inStock", "orderable"].includes(item.field)).map(item => [item.field, item.value])).toEqual([["inStock", "true"], ["orderable", "true"]]);
    expect(result.offer.city).toBe("Казань");
    expect(checked.status).toBe("confirmed");
    expect(checked.reasons).toEqual([]);
  });
  for (const [name, controls, expected] of [
    ["missing", [], null],
    ["disabled", [{ label: "В корзину", disabled: true }], false],
    ["hidden", [{ label: "В корзину", hidden: true }], null],
    ["unrelated", [{ label: "Сообщить о поступлении" }], null],
  ] as const) test(`основной контроль заказа: ${name}`, async () => {
    const f = fixture({}, card());
    f.useDom();
    f.setControls([...controls]);
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.orderable).toBe(expected);
  });
  for (const [content, expected] of [["0 ₽", 0], ["120 ₽", 12000], ["~120 ₽", null]] as const) test(`сбор только из явного customsDuty: ${content}`, async () => {
    const f = fixture({}, { widgetStates: { ...card().widgetStates, "webIconWithText-1": { params: { mode: "customsDuty" }, textRs: [{ content }] } } });
    f.useDom();
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.offer.feeKopecks).toBeNull();
      expect(result.offer.evidence.filter(item => item.field === "customsDutyKopecks").map(item => item.value)).toEqual(expected === null ? [] : [String(expected)]);
    }
  });
  for (const [name, current, expected] of [
    ["другой город", { city: "Омск" }, "Омск"],
    ["адрес вместо города", { city: "улица Ленина" }, null],
    ["номер дома", { city: "Казань 12" }, null],
    ["только адрес", { fullName: "не экспортировать", name: "не экспортировать", address: "не экспортировать" }, null],
  ] as const) test(`город только из location.current.city: ${name}`, async () => {
    const f = fixture({}, { ...card(), location: { current } });
    f.setControls([{ label: "Купить" }]);
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.offer.city).toBe(expected);
    expect(JSON.stringify(result)).not.toContain("не экспортировать");
    expect(verify(query, result.offer, result.offer, null).status).toBe(expected ? "rejected" : "insufficient_data");
  });
  test("город из текущего Composer связан с gallery SKU без SKU в heading", async () => {
    const payload = card();
    payload.widgetStates["webProductHeading-1"] = JSON.stringify({ title: "Кабель USB4", seller: { sellerId: "77" } });
    const f = fixture({}, { ...payload, widgetStates: { ...payload.widgetStates, "webGallery-1": JSON.stringify({ sku: "123" }) }, location: { current: { city: "Казань", name: "не экспортировать" } } });
    f.setControls([{ label: "В корзину" }]);
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.offer.city).toBe("Казань");
    expect(verify(query, result.offer, result.offer, null).status).toBe("confirmed");
    expect(JSON.stringify(result)).not.toContain("не экспортировать");
  });
  test("gallery другого SKU конфликтует с основным товаром и не подтверждает город", async () => {
    const payload = card();
    const f = fixture({}, { ...payload, widgetStates: { ...payload.widgetStates, "webGallery-1": { sku: "124" } }, location: { current: { city: "Казань" } } });
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("unrecognized");
    expect("offer" in result).toBe(false);
  });
  test("конфликт текущих городов не экспортирует выбранный наугад", async () => {
    const f = fixture({}, [
      { ...card(), location: { current: { city: "Казань" } } },
      { ...card(), location: { current: { city: "Омск" } } },
    ]);
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.city).toBeNull();
  });
  test("город из постороннего объекта и поиска не подтверждает карточку", async () => {
    const f = fixture({ ...search(), location: { current: { city: "Казань" } } }, { ...card(), unrelated: { location: { current: { city: "Казань" } } } });
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.city).toBeNull();
  });
  test("наличие не подменяется активной кнопкой заказа", async () => {
    const payload = card();
    payload.widgetStates["webPrice-1"] = JSON.stringify({ price: "1300 ₽", isAvailable: false });
    const f = fixture({}, payload);
    f.setControls([{ label: "Купить" }]);
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.offer).toMatchObject({ inStock: false, orderable: true });
    expect(verify(query, result.offer, result.offer, null).status).toBe("rejected");
  });
  test("cardOnly: цена карты не становится обычной ценой", async () => {
    const f = fixture(search([tile("123", true)]));
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe("candidates");
    expect(result.offers[0]).toMatchObject({ sku: "123", priceKopecks: null, conditionalPrice: { kopecks: 120000, condition: "Ozon Карта" }, feeKopecks: null, city: null, orderable: null });
    expect(result.offers[0].url).toBe("https://www.ozon.ru/product/cable-123/?seller=77");
  });
  test("один SKU сохраняет разных продавцов и их цены, точный повтор удаляется", async () => {
    const first = tile();
    const second = { ...tile(), sellerId: "88", action: { link: "/product/cable-123/?seller=88" }, mainState: [
      { type: "textAtom", textAtom: { text: "Кабель USB4" } },
      { type: "priceV2", priceV2: { price: [{ text: "1 500 ₽", textStyle: "PRICE" }] } },
    ] };
    const f = fixture(search([first, second, first]));
    const result = await searchOzon(query, 1, f.io);
    expect(result.offers.map(offer => [offer.sku, offer.sellerId, offer.url, offer.priceKopecks])).toEqual([
      ["123", "77", "https://www.ozon.ru/product/cable-123/?seller=77", 120000],
      ["123", "88", "https://www.ozon.ru/product/cable-123/?seller=88", 150000],
    ]);
  });
  test("nestedComposer: вложенные widgetStates и обычная цена плитки", async () => {
    const f = fixture({ data: search() });
    const result = await searchOzon(query, 1, f.io);
    expect(result.offers[0]).toMatchObject({ sku: "123", priceKopecks: 120000 });
    expect(f.calls.page).toEqual([]);
  });
  test("renderRequired: нераспознанная выдача читается в собственной вкладке", async () => {
    const f = fixture("<html></html>", search());
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe("candidates");
    expect(result.offers[0].priceKopecks).toBe(120000);
    expect(f.calls.page).toEqual(["https://www.ozon.ru/search/?text=%D0%9A%D0%B0%D0%B1%D0%B5%D0%BB%D1%8C+USB4&page=1"]);
  });
  test("cardVerification: карточка всегда свежая и сохраняет неизвестный город", async () => {
    const f = fixture(search());
    f.useDom();
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.offer).toMatchObject({ sku: "123", sellerId: "77", variant: "0.25 м", article: "CBL-25", priceKopecks: 130000, conditionalPrice: { kopecks: 110000, condition: "Ozon Карта" }, feeKopecks: null, inStock: true, orderable: null, city: null });
    expect(f.calls.http).toEqual([]);
  });
  for (const [name, value, seller] of [["changedSeller", "123", "88"], ["wrongSku", "124", "77"]]) test(name, async () => {
    const f = fixture(search(), card(value, seller));
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("unrecognized");
    expect("reason" in result && result.reason).toBe(name === "wrongSku" ? "sku_changed" : "seller_changed");
    expect(f.calls.page.length).toBe(1);
  });
  test("changedVariant: не объединяет соседние комплектации", async () => {
    const f = fixture(search());
    const result = await readOzonCard({ ...ref, variant: "0.2 м" }, f.io);
    expect(result).toMatchObject({ status: "unrecognized", reason: "variant_changed" });
  });
  test("noRetryOnBlock: отказ HTTP не вызывает браузерный обход", async () => {
    const f = fixture({ status: "blocked", reason: "http_403" });
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe("blocked");
    expect(f.calls.http.length).toBe(1);
    expect(f.calls.page).toEqual([]);
  });
  for (const [name, body, status] of [
    ["HTML с точными заголовками Captcha", "<html><title>Captcha</title><h1>Captcha</h1></html>", "manual_check"],
    ["JSON captcha", { error: "captcha" }, "manual_check"],
    ["JSON captcha перед пустым grid", { error: "captcha", ...search([]) }, "manual_check"],
    ["структурированный отказ доступа", { error: { code: "ACCESS_DENIED" }, ...search([]) }, "blocked"],
  ] as const) test(`${name}: отказ не запускает новый путь чтения`, async () => {
    const f = fixture(body);
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe(status);
    expect(result.offers).toEqual([]);
    expect(f.calls.http.length).toBe(1);
    expect(f.calls.page).toEqual([]);
  });
  test("captcha в описании товара не означает отказ доступа", async () => {
    const f = fixture({ description: "Тестовый кабель для стенда captcha", ...search() });
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe("candidates");
    expect(result.offers[0].sku).toBe("123");
    expect(f.calls.page).toEqual([]);
  });
  test("captcha в HTML-описании не мешает отрисованной выдаче", async () => {
    const f = fixture("<html><p>Описание товара captcha</p></html>", search());
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe("candidates");
    expect(f.calls.page.length).toBe(1);
  });
  for (const manufacturerFirst of [true, false]) test(`артикул производителя не заменяется общим: порядок ${manufacturerFirst}`, async () => {
    const manufacturerArticle = { name: "Артикул производителя", values: [{ text: "CBL-25" }] };
    const storeArticle = { name: "Артикул", values: [{ text: "123" }] };
    const payload = card();
    payload.widgetStates["webShortCharacteristics-1"] = JSON.stringify({ characteristics: manufacturerFirst ? [manufacturerArticle, storeArticle] : [storeArticle, manufacturerArticle] });
    const f = fixture({}, payload);
    const result = await readOzonCard({ ...ref, variant: null }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.offer.article).toBe("CBL-25");
      expect(result.offer.evidence.filter(entry => entry.field === "article").map(entry => entry.value)).toEqual(["CBL-25"]);
    }
  });
  test("общий артикул без артикула производителя остаётся неизвестным", async () => {
    const payload = card();
    payload.widgetStates["webShortCharacteristics-1"] = JSON.stringify({ characteristics: [{ name: "Артикул", values: [{ text: "123" }] }] });
    const f = fixture({}, payload);
    const result = await readOzonCard({ ...ref, variant: null }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.offer.article).toBeNull();
      expect(result.offer.evidence.filter(entry => entry.field === "article")).toEqual([]);
    }
  });
  test("untrustedPagination: внешний nextPage не становится запросом", async () => {
    const f = fixture(search([tile()], "https://other.example/steal"));
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe("candidates");
    expect(result.hasNextPage).toBe(false);
    expect(f.calls.http.length).toBe(1);
  });
  test("pagination: только следующая страница той же выдачи до лимита", async () => {
    const f = fixture(search([tile()], "/search/?text=Кабель+USB4&page=2"));
    expect((await searchOzon(query, 1, f.io)).hasNextPage).toBe(true);
    expect((await searchOzon(query, 2, f.io)).hasNextPage).toBe(false);
  });
  test("empty: пустой основной grid исключает рекомендации", async () => {
    const f = fixture({ widgetStates: { ...search([]).widgetStates, "recommendations-1": JSON.stringify({ items: [tile()] }) } });
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe("empty");
    expect(result.offers).toEqual([]);
  });
  test("unknowns: отсутствие цены и доступности не создаёт нули или заказ", async () => {
    const f = fixture(search(), { widgetStates: { "webProductHeading-1": JSON.stringify({ title: "Кабель", sku: "123" }), "webPrice-1": JSON.stringify({ cardPrice: "900 ₽" }) } });
    const result = await readOzonCard({ source: "ozon", url, city: "Казань", sku: "123" }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer).toMatchObject({ priceKopecks: null, feeKopecks: null, sellerId: null, orderable: null, inStock: null, conditionalPrice: { kopecks: 90000, condition: "Ozon Карта" } });
  });
  test("origin drift: сериализованный extractor останавливается до возврата", async () => {
    const f = fixture(search());
    f.setDrift();
    expect(await readOzonCard(ref, f.io)).toMatchObject({ status: "stopped", reason: "origin_changed" });
  });
  test("captcha: сохраняет приостановленную цель без повторного чтения", async () => {
    const f = fixture(search());
    f.setBlock("captcha");
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("paused");
    if (result.status === "paused") expect(result.paused.reason).toBe("captcha");
    expect(f.calls.page.length).toBe(1);
  });
  test("unsafe URL: не открывает чужой origin", async () => {
    const f = fixture(search());
    expect(await readOzonCard({ ...ref, url: "https://other.example/product/123/" }, f.io)).toMatchObject({ status: "blocked" });
    expect(f.calls.page).toEqual([]);
  });
  test("unparseable grid: повреждённые плитки не доказывают пустоту", async () => {
    const f = fixture(search([{ ...tile(), sku: "999" }]), search([{ sku: "123" }]));
    expect((await searchOzon(query, 1, f.io)).status).toBe("unrecognized");
  });
  test("seller URL: продавец из прямой ссылки также требует совпадения", async () => {
    const f = fixture(search(), card("123", "88"));
    expect(await readOzonCard({ source: "ozon", url: `${url}?seller=77`, city: "Казань" }, f.io)).toMatchObject({ status: "unrecognized", reason: "seller_changed" });
  });
  test("serialized data: текст страницы остаётся данными без исполнения и лишних полей", async () => {
    const payload = card();
    payload.widgetStates["webProductHeading-1"] = JSON.stringify({ title: "${globalThis.unsafe = true}", sku: "123", seller: { sellerId: "77" }, account: "не выбирать" });
    const f = fixture({}, payload);
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.offer.title).toBe("${globalThis.unsafe = true}");
      expect(JSON.stringify(result)).not.toContain("не выбирать");
    }
    expect("unsafe" in globalThis).toBe(false);
  });
  test("card price ambiguity: зачёркнутая цена и диапазон не становятся текущей", async () => {
    const f = fixture({}, card("123", "77", "900–1200 ₽"));
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer).toMatchObject({ priceKopecks: null, conditionalPrice: { kopecks: 110000, condition: "Ozon Карта" } });
  });
  test("page limit: не обращается к третьей странице", async () => {
    const f = fixture(search());
    expect((await searchOzon(query, 3, f.io)).status).toBe("unrecognized");
    expect(f.calls.http).toEqual([]);
    expect(f.calls.page).toEqual([]);
  });
  test("offer identity: не объединяет другой оффер того же SKU", async () => {
    const f = fixture(search());
    expect(await readOzonCard({ ...ref, offerId: "old" }, f.io)).toMatchObject({ status: "unrecognized", reason: "offer_changed" });
  });
  test("brand: бренд без производителя не подтверждает изготовителя", async () => {
    const payload = card();
    payload.widgetStates["webShortCharacteristics-1"] = JSON.stringify({ characteristics: [{ name: "Бренд", values: [{ text: "Cable Brand" }] }] });
    const f = fixture({}, payload);
    const result = await readOzonCard({ source: "ozon", url, city: "Казань" }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.manufacturer).toBeNull();
  });
  test("sellerCell: явный sellerId из текущего продавца и tracking SKU", async () => {
    const f = fixture({}, { widgetStates: {
      "webProductHeading-1": { title: "Кабель" },
      "webSale-1": { cellTrackingInfo: { product: { sku: "123" } }, offer: { isAvailable: false } },
      "webCurrentSeller-1": { sellerCell: { sellerId: "77", id: "not-a-seller" } },
    } });
    const result = await readOzonCard({ ...ref, variant: null }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer).toMatchObject({ sellerId: "77", inStock: false, priceKopecks: null, orderable: null });
  });
  test("textAtom: альтернативная плитка сохраняет обычную и условную цены", async () => {
    const f = fixture(search([{ sku: "123", action: { link: "/product/123/" }, mainState: [
      { type: "textAtom", textAtom: { text: "Кабель" } },
      { type: "priceV2", priceV2: { price: [{ text: "990 ₽", textStyle: "CARD_PRICE" }, { text: "1100 ₽", textStyle: "PRICE" }] } },
    ] }]));
    const result = await searchOzon(query, 1, f.io);
    expect(result.offers[0]).toMatchObject({ priceKopecks: 110000, conditionalPrice: { kopecks: 99000, condition: "Ozon Карта" } });
  });
  test("pagination query drift: чужой запрос не подтверждает продолжение", async () => {
    const f = fixture(search([tile()], "/search/?text=другое&page=2"));
    expect((await searchOzon(query, 1, f.io)).hasNextPage).toBe(false);
  });
  test("вложенные чужие виджеты не подменяют основную цену и свойства", async () => {
    const f = fixture({}, { ...card(), unrelated: { widgetStates: {
      "webPrice-2": { sku: "999", sellerId: "88", price: "1 ₽", isAvailable: false },
      "webShortCharacteristics-2": { characteristics: [{ name: "Длина", values: ["1 м"] }] },
    } } });
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer).toMatchObject({ priceKopecks: 130000, variant: "0.25 м", inStock: true });
  });
  for (const binding of [{ sku: "999" }, { sku: "123", sellerId: "88" }]) test(`чужая привязка первичного виджета не меняет цену ${JSON.stringify(binding)}`, async () => {
    const f = fixture({}, { widgetStates: { ...card().widgetStates, "webPrice-2": { ...binding, price: "1 ₽" } } });
    f.useMixed();
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.priceKopecks).toBe(130000);
  });
  test("смешанные root и data-state не удваивают и не перезаписывают основной оффер", async () => {
    const f = fixture({}, card());
    f.useMixed();
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer).toMatchObject({ priceKopecks: 130000, sellerId: "77", variant: "0.25 м" });
  });
  for (const bound of [true, false]) test(`дополнительный data-state требует собственной привязки: ${bound}`, async () => {
    const payload = card();
    delete (payload.widgetStates as Record<string, unknown>)["webPrice-1"];
    const f = fixture({}, payload);
    f.useMixed({ "webPrice-2": { ...(bound ? { sku: "123", sellerId: "77" } : {}), price: "1400 ₽" } });
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.priceKopecks).toBe(bound ? 140000 : null);
  });
  test("неоднозначные первичные цены остаются неизвестными", async () => {
    const f = fixture({}, { widgetStates: { ...card().widgetStates, "webPrice-2": { price: "1 ₽", cardPrice: "2 ₽", isAvailable: false } } });
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer).toMatchObject({ priceKopecks: null, conditionalPrice: null, inStock: null });
  });
  for (const reason of ["captcha", "login_required"]) test(`JSON ${reason} сохраняет вкладку`, async () => {
    const f = fixture({}, { error: reason, ...card() });
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("paused");
    if (result.status === "paused") expect(result.paused.reason).toBe(reason === "captcha" ? "captcha" : "login");
    expect(f.calls.closes).toBe(0);
  });
  test("общие публичные характеристики сохраняют исходные названия без личных полей", async () => {
    const f = fixture({}, { widgetStates: { ...card().widgetStates, "webShortCharacteristics-1": { characteristics: [
      { name: "Цвет товара", values: ["Чёрный"] }, { name: "Адрес доставки", values: ["PRIVATE_MARKER"] }, { name: "Телефон", values: ["PRIVATE_MARKER"] }, { name: "Account", values: ["PRIVATE_MARKER"] }, { name: "Имя получателя", values: ["PRIVATE_MARKER"] },
    ] } } });
    const result = await readOzonCard({ ...ref, variant: null }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.evidence).toContainEqual(expect.objectContaining({ field: "Цвет товара", value: "Чёрный" }));
    expect(JSON.stringify(result)).not.toContain("PRIVATE_MARKER");
  });
  test("unrecognized: неизвестная структура не означает пустую выдачу", async () => {
    const f = fixture({}, {});
    expect((await searchOzon(query, 1, f.io)).status).toBe("unrecognized");
    expect(f.calls.page.length).toBe(1);
  });
});
