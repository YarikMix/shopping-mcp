import { describe, expect, test } from "bun:test";
import { readPage } from "../src/browser.ts";
import { readAddress } from "../src/http.ts";
import { verify, withVariantDetails } from "../src/verify.ts";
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
  let landing: string | undefined;
  let afterEvaluation: string | undefined;
  let controls: { label: string; disabled?: boolean; hidden?: boolean }[] = [];
  const tools = ["get_server_version", "list_pages", "new_page", "close_page", "take_snapshot", "evaluate_script"];
  const meta = { generation: "g", structured: true, background: true, tools: tools.map(n => `mcp__chrome_devtools_${n}`) };
  const pack = (data: object, rawContent?: string) => ({ details: { structuredContent: { agentBrowser: meta, ...data }, rawContent } });
  const tool: Tool = {};
  for (const name of tools) tool[`mcp__chrome_devtools_${name}`] = async args => {
    if (name === "get_server_version") return pack({ upstreamVersion: "1.0.0", sourceCommit: "a".repeat(40), pluginVersion: `1.0.0-y.${"a".repeat(7)}`, buildKind: "release" });
    if (name === "new_page") { calls.page.push(String(args.url)); active = landing ?? String(args.url); created = true; return pack({ createdPage: { id: 1, targetId: "t" } }); }
    if (name === "list_pages") return pack({ pages: created ? [{ id: 1, targetId: "t", url: active, ownership: { state: "self" } }] : [] });
    if (name === "take_snapshot") return pack({ snapshot: { id: "doc", role: "RootWebArea", url: active } });
    if (name === "close_page") { calls.closes++; created = false; return pack({}); }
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
    if (afterEvaluation) active = afterEvaluation;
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
  return { io, calls, setDrift: () => { drift = true; }, setBlock: (value: string) => { blocked = value; }, useDom: () => { dom = true; }, useMixed: (widgets?: Record<string, unknown>) => { dom = true; mixed = true; renderedWidgets = widgets; }, setControls: (value: typeof controls) => { controls = value; }, setLanding: (value: string) => { landing = value; }, setAfterEvaluation: (value: string) => { afterEvaluation = value; } };
}

describe("Ozon", () => {
  const brandQuery: Query = { text: "сироп Acme", city: "Казань", requirements: [{ field: "Бренд", value: "Acme" }] };
  const predictedBrand = "https://www.ozon.ru/search/?text=сироп+Acme&from_global=true&deny_category_prediction=true&brand_was_predicted=true&brand=123";
  for (const requirements of [[{ field: "Бренд", value: "Acme" }], [{ field: "бренд", value: " ＡＣＭＥ " }, { field: "БРЕНД", value: "acme" }]]) test("фильтр бренда сохраняет оговорку и чистую пагинацию", async () => {
    const f = fixture({}, search([tile("789")], "/search/?text=сироп+Acme&page=2"));
    f.setLanding(predictedBrand);
    const first = await searchOzon({ ...brandQuery, requirements }, 1, f.io);
    expect(first.status).toBe("candidates");
    expect(first.reasons).toContain("Ozon сузил выдачу по бренду, совпадение проверяется по карточке");
    expect(first.hasNextPage).toBe(true);
    expect(JSON.stringify(first)).not.toContain("brand=123");
    f.setLanding("https://www.ozon.ru/search/?text=сироп+Acme&page=2");
    await searchOzon(brandQuery, 2, f.io);
    expect(f.calls.page.at(-1)).toBe("https://www.ozon.ru/search/?text=%D1%81%D0%B8%D1%80%D0%BE%D0%BF+Acme&page=2");
  });
  for (const requirements of [[], [{ field: "Бренд", value: "Other" }], [{ field: "Бренд", value: "Acme" }, { field: "бренд", value: "Other" }], [{ field: "Бренд", value: "" }]]) test("нет согласованного явного бренда, нет допуска", async () => {
    const f = fixture({}, search());
    f.setLanding(predictedBrand);
    expect((await searchOzon({ ...brandQuery, requirements }, 1, f.io)).status).toBe("manual_check");
    expect(f.calls.scripts).toEqual([]);
  });
  for (const models of [[], ["Acme"]]) test(`alternatives без требования нуждается в непустом selection ${models}`, async () => {
    const f = fixture({}, search());
    f.setLanding(predictedBrand);
    const alternatives = { kind: "descriptive" as const, brand: "Acme", category: "сироп", exactText: "сироп Acme", widerText: "сироп", allowPack: false, allowBrand: true };
    const result = await searchOzon({ ...brandQuery, requirements: [], alternatives, selection: { kind: "product", models } }, 1, f.io);
    expect(result.status).toBe(models.length ? "candidates" : "manual_check");
  });
  for (const brand of ["Acme", "Other"]) test(`точное alternatives согласуется с требованиями ${brand}`, async () => {
    const f = fixture({}, search());
    f.setLanding(predictedBrand);
    const alternatives = { kind: "descriptive" as const, brand, category: "сироп", exactText: "сироп Acme", widerText: "сироп", allowPack: false, allowBrand: true };
    const result = await searchOzon({ ...brandQuery, alternatives, selection: { kind: "product", models: ["Acme"] } }, 1, f.io);
    expect(result.status).toBe(brand === "Acme" ? "candidates" : "manual_check");
  });
  test("конфликт alternatives и требования запрещает фильтр без selection", async () => {
    const f = fixture({}, search());
    f.setLanding(predictedBrand);
    const alternatives = { kind: "descriptive" as const, brand: "Other", category: "сироп", exactText: "сироп Acme", widerText: "сироп", allowPack: false, allowBrand: true };
    expect((await searchOzon({ ...brandQuery, alternatives }, 1, f.io)).status).toBe("manual_check");
    expect(f.calls.scripts).toEqual([]);
  });
  test("категория ведёт на чистую вторую страницу с сигналом третьей", async () => {
    const f = fixture({}, search([tile()], "/search/?text=cable&page=2"));
    f.setLanding("https://www.ozon.ru/category/cables/?text=cable&category_was_predicted=true&deny_category_prediction=true");
    const first = await searchOzon({ ...query, text: "cable" }, 1, f.io);
    expect(first.status).toBe("candidates");
    expect(first.hasNextPage).toBe(true);
    const secondFixture = fixture({}, search([tile()], "/search/?text=cable&page=3"));
    const second = await searchOzon({ ...query, text: "cable" }, 2, secondFixture.io);
    expect(second.hasNextPage).toBe(true);
    expect(secondFixture.calls.page.at(-1)).toBe("https://www.ozon.ru/search/?text=cable&page=2");
  });
  test("расширенный текст не допускает фильтр даже с требованием Бренд", async () => {
    const f = fixture({}, search());
    f.setLanding(predictedBrand);
    const alternatives = { kind: "descriptive" as const, brand: "Acme", category: "сироп", exactText: "сироп Acme Ваниль", widerText: "сироп Acme", allowPack: false, allowBrand: true };
    expect((await searchOzon({ ...brandQuery, alternatives, selection: { kind: "product", models: ["Acme"] } }, 1, f.io)).status).toBe("manual_check");
    expect(f.calls.scripts).toEqual([]);
  });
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
  test("вторая страница сообщает о третьей без разрешения её чтения", async () => {
    const f = fixture(search([tile()], "/search/?text=Кабель+USB4&page=3"));
    const result = await searchOzon(query, 2, f.io);
    expect(result.hasNextPage).toBe(true);
    expect(f.calls.http).toHaveLength(1);
    expect(f.calls.page).toEqual([]);
    expect((await searchOzon(query, 3, f.io)).status).toBe("unrecognized");
    expect(f.calls.http).toHaveLength(1);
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
  for (const [name, price, cardPrice, priceKopecks, cardKopecks] of [
    ["наблюдаемая группа U+2009", "12\u2009345\u2009₽", "11\u2009876\u2009₽", 1234500, 1187600],
    ["несколько групп U+2009 с копейками", "12\u2009345\u2009678,90\u2009₽", "1\u2009234\u2009567.89\u2009₽", 1234567890, 123456789],
    ["только Ozon Карта с U+2009", "неизвестно", "11\u2009876\u2009₽", null, 1187600],
    ["слишком короткая группа", "12\u200934\u2009₽", "11\u200987\u2009₽", null, null],
    ["лишняя соседняя цифра в группе", "12\u20093456\u2009₽", "11\u20098765\u2009₽", null, null],
    ["четыре начальные цифры", "1234\u2009567\u2009₽", "9876\u2009543\u2009₽", null, null],
    ["неполная средняя группа", "1\u200923\u2009456\u2009₽", "9\u200987\u2009654\u2009₽", null, null],
    ["двойной разделитель", "12\u2009\u2009345\u2009₽", "11\u2009\u2009876\u2009₽", null, null],
    ["соседняя цифра после валюты", "12\u2009345\u2009₽6", "11\u2009876\u2009₽5", null, null],
    ["другие Unicode-пробелы не принимаются", "12\u200a345\u2009₽", "11\u2003876\u2009₽", null, null],
  ] as const) {
    const expected = { priceKopecks, conditionalPrice: cardKopecks === null ? null : { kopecks: cardKopecks, condition: "Ozon Карта" } };
    for (const rendered of [false, true]) test(`цены поиска ${rendered ? "data-state" : "Composer"}: ${name}`, async () => {
      const payload = search([{ ...tile(), mainState: [
        { type: "textDS", id: "name", textDS: { text: "Кабель USB4" } },
        { type: "priceV2", priceV2: { price: [{ text: price, textStyle: "PRICE" }, { text: cardPrice, textStyle: "CARD_PRICE" }] } },
      ] }]);
      const f = fixture(rendered ? "<html></html>" : payload, payload);
      if (rendered) f.useDom();
      const result = await searchOzon(query, 1, f.io);
      expect(result.status).toBe("candidates");
      expect(result.offers[0]).toMatchObject(expected);
    });
    test(`цены прямой карточки data-state: ${name}`, async () => {
      const payload = card();
      payload.widgetStates["webPrice-1"] = JSON.stringify({ price, cardPrice });
      const f = fixture({}, payload);
      f.useDom();
      const result = await readOzonCard(ref, f.io);
      expect(result.status).toBe("ok");
      if (result.status === "ok") expect(result.offer).toMatchObject(expected);
    });
  }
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
  test("точный Composer 307 переключает только на исходную отрисованную выдачу", async () => {
    const f = fixture({ status: "blocked", reason: "composer_render_required" }, search());
    f.useDom();
    expect((await searchOzon(query, 1, f.io)).status).toBe("candidates");
    expect(f.calls.http).toHaveLength(1);
    expect(f.calls.page).toEqual(["https://www.ozon.ru/search/?text=%D0%9A%D0%B0%D0%B1%D0%B5%D0%BB%D1%8C+USB4&page=1"]);
  });
  test("наблюдаемые data-state плитки без продавца не выдумывают доступность", async () => {
    const item = tile();
    const f = fixture("<html></html>", search([{ ...item, sellerId: undefined, action: { link: "/product/cable-123/?sh=opaque123" } }]));
    f.useDom();
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe("candidates");
    expect(result.offers[0]).toMatchObject({ sku: "123", sellerId: null, priceKopecks: 120000, inStock: null, orderable: null, url });
  });
  test("отрисованный category landing сохраняет исходный запрос и не пересылает флаги", async () => {
    const f = fixture("<html></html>", search());
    f.useDom();
    f.setLanding("https://www.ozon.ru/category/cables-123/brand-456/?__rr=1&abt_att=1&brand_was_predicted=true&category_was_predicted=true&deny_category_prediction=true&text=%D0%9A%D0%B0%D0%B1%D0%B5%D0%BB%D1%8C+USB4");
    const result = await searchOzon(query, 1, f.io);
    expect(result.status).toBe("candidates");
    expect(f.calls.page).toEqual(["https://www.ozon.ru/search/?text=%D0%9A%D0%B0%D0%B1%D0%B5%D0%BB%D1%8C+USB4&page=1"]);
    expect(JSON.stringify(result)).not.toContain("__rr");
    expect(JSON.stringify(result)).not.toContain("abt_att");
  });
  for (const landing of [
    "https://www.ozon.ru/category/cables-123/?category_was_predicted=true&deny_category_prediction=true&text=cable",
    "https://www.ozon.ru/search/?from_global=true&text=cable",
    "https://www.ozon.ru/search/?__rr=1&from_global=true&text=cable",
    "https://www.ozon.ru/search/?text=cable&from_global=true&__rr=1",
    "https://www.ozon.ru/search/?text=cable&page=1&__rr=1&abt_att=1",
    "https://www.ozon.ru/category/cables-123/brand-456/?brand_was_predicted=true&category_was_predicted=true&deny_category_prediction=true&text=cable",
    "https://www.ozon.ru/category/cables-123/brand-456/?__rr=1&abt_att=1&brand_was_predicted=true&category_was_predicted=true&deny_category_prediction=true&text=cable",
  ]) for (const [nextPage, hasNextPage] of [
    ["/search/?text=cable&page=2", true],
    ["/search/?text=other&page=2", false],
    ["https://example.org/search/?text=cable&page=2", false],
    ["/search/?text=cable&page=2&page=2", false],
    ["/search/?text=cable&page=1", false],
    ["/search/?text=cable&page=2&__rr=1", false],
    ["/search/?text=cable&page=2&extra=1", false],
    ["/search/?text=cable&text=cable&page=2", false],
  ] as const) test(`пагинация канонической первой страницы ${landing} -> ${nextPage}`, async () => {
    const f = fixture("<html></html>", search([tile()], nextPage));
    f.useDom();
    f.setLanding(landing);
    const result = await searchOzon({ ...query, text: "cable" }, 1, f.io);
    expect(result.status).toBe("candidates");
    expect(result.hasNextPage).toBe(hasNextPage);
    expect(result.offers[0].sku).toBe("123");
    expect(f.calls.page).toEqual(["https://www.ozon.ru/search/?text=cable&page=1"]);
    expect(f.calls.http).toHaveLength(1);
  });
  for (const base of [
    "https://www.ozon.ru/search/?text=cable&page=1",
    "https://www.ozon.ru/category/cables-123/brand-456/?brand_was_predicted=true&category_was_predicted=true&deny_category_prediction=true&text=cable",
  ]) for (const suffix of ["&__rr=1", "&abt_att=1", "&__rr=2&abt_att=1", "&__rr=1&abt_att=2", "&__rr=1&abt_att=1&__rr=1", "&__rr=1&abt_att=1&unexpected=1", "&__rr=1&abt_att=1&text=other", "&__rr=1&abt_att=1&page=2"]) test(`неподтверждённые service-параметры останавливают чтение ${base}${suffix}`, async () => {
    const f = fixture("<html></html>", search([tile()], "/search/?text=cable&page=2"));
    f.useDom();
    f.setLanding(base + suffix);
    const result = await searchOzon({ ...query, text: "cable" }, 1, f.io);
    expect(result.status).toBe("manual_check");
    expect(result.offers).toEqual([]);
    expect(result.hasNextPage).toBe(false);
    expect(f.calls.scripts).toEqual([]);
    expect(f.calls.http).toHaveLength(1);
  });
  for (const suffix of [
    "__rr=2&from_global=true&text=cable",
    "__rr=1&from_global=false&text=cable",
    "__rr=1&from_global=true",
    "__rr=1&from_global=true&text=other",
    "__rr=1&from_global=true&text=cable&text=cable",
    "__rr=1&from_global=true&text=cable&__rr=1",
    "__rr=1&from_global=true&text=cable&from_global=true",
    "__rr=1&from_global=true&text=cable&extra=1",
    "__rr=1&from_global=true&text=cable&page=1",
    "__rr=1&from_global=true&text=cable&abt_att=1",
  ]) test(`отрисованный from_global отвергает изменённый arrival ${suffix}`, async () => {
    const f = fixture("<html></html>", search([tile()], "/search/?text=cable&page=2"));
    f.useDom();
    f.setLanding("https://www.ozon.ru/search/?" + suffix);
    const result = await searchOzon({ ...query, text: "cable" }, 1, f.io);
    expect(result.status).toBe("manual_check");
    expect(result.offers).toEqual([]);
    expect(result.hasNextPage).toBe(false);
    expect(f.calls.scripts).toEqual([]);
  });
  test("from_global arrival не пересылает __rr на вторую страницу и в данные", async () => {
    const f = fixture("<html></html>", search([tile()], "/search/?text=cable&page=2"));
    f.useDom();
    f.setLanding("https://www.ozon.ru/search/?__rr=1&from_global=true&text=cable");
    const first = await searchOzon({ ...query, text: "cable" }, 1, f.io);
    expect(first.status).toBe("candidates");
    expect(first.hasNextPage).toBe(true);
    f.setLanding("https://www.ozon.ru/search/?text=cable&page=2");
    const second = await searchOzon({ ...query, text: "cable" }, 2, f.io);
    expect(second.status).toBe("candidates");
    expect(second.hasNextPage).toBe(false);
    expect(f.calls.page).toEqual(["https://www.ozon.ru/search/?text=cable&page=1", "https://www.ozon.ru/search/?text=cable&page=2"]);
    expect(f.calls.http).toEqual([
      "https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=%2Fsearch%2F%3Ftext%3Dcable%26page%3D1",
      "https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=%2Fsearch%2F%3Ftext%3Dcable%26page%3D2",
    ]);
    expect(JSON.stringify([first, second])).not.toContain("__rr");
    expect(JSON.stringify([first, second])).not.toContain("from_global");
  });
  test("from_global arrival остаётся заморожен после исполнения extractor", async () => {
    const f = fixture("<html></html>", search([tile()], "/search/?text=cable&page=2"));
    f.useDom();
    f.setLanding("https://www.ozon.ru/search/?__rr=1&from_global=true&text=cable");
    f.setAfterEvaluation("https://www.ozon.ru/search/?from_global=true&text=cable");
    const result = await searchOzon({ ...query, text: "cable" }, 1, f.io);
    expect(result.status).toBe("manual_check");
    expect(result.offers).toEqual([]);
    expect(result.hasNextPage).toBe(false);
    expect(f.calls.scripts).toHaveLength(1);
  });
  test("служебный sh первого прибытия не выходит из карточки и evidence", async () => {
    const f = fixture({}, card());
    f.setLanding(url + "?sh=opaque_123");
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    expect(JSON.stringify(result)).not.toContain("opaque_123");
    expect(f.calls.page).toEqual([url]);
  });
  test("основные gallery и sticky привязывают наблюдаемую карточку без выдуманного наличия", async () => {
    const f = fixture({}, { widgetStates: {
      "webGallery-1": { sku: "123" }, "webStickyProducts-1": { sku: "123" },
      "webProductHeading-1": { title: "Кабель" }, "webCurrentSeller-1": { sellerCell: { sellerId: "77" } },
      "webPrice-1": { price: "1300 ₽", cardPrice: "1100 ₽" },
    } });
    f.useDom();
    const result = await readOzonCard({ ...ref, variant: null }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer).toMatchObject({ sku: "123", sellerId: "77", priceKopecks: 130000, inStock: null });
  });
  test("slug продавца только из sticky того же SKU получает отдельное пространство имён", async () => {
    const f = fixture({}, { widgetStates: {
      "webGallery-1": { sku: "123" }, "webStickyProducts-1": { sku: "123", seller: { link: "/seller/cable-store/" } },
      "webProductHeading-1": { title: "Кабель" }, "webPrice-1": { price: "1300 ₽" },
    } });
    f.useDom();
    const result = await readOzonCard({ source: "ozon", url, city: "Казань", sku: "123" }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer).toMatchObject({ sellerId: "ozon_slug_cable-store", city: null, inStock: null });
    expect(JSON.stringify(result)).not.toContain("/seller/");
    expect(await readOzonCard({ ...ref, variant: null }, f.io)).toMatchObject({ status: "unrecognized", reason: "seller_changed" });
  });
  for (const link of ["https://example.org/seller/cable-store/", "/seller/cable-store/?token=hidden", "/seller/cable%2Fstore/", "/seller/cable-store/#fragment", "/seller/cable-store/extra/"]) test(`чужой или неоднозначный seller link не становится identity ${link}`, async () => {
    const f = fixture({}, { widgetStates: {
      "webStickyProducts-1": { sku: "123", seller: { link } }, "webProductHeading-1": { title: "Кабель" },
    } });
    const result = await readOzonCard({ source: "ozon", url, city: "Казань", sku: "123" }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.sellerId).toBeNull();
  });
  test("slug без собственного SKU не связывается по соседней gallery", async () => {
    const f = fixture({}, { widgetStates: {
      "webGallery-1": { sku: "123" }, "webStickyProducts-1": { seller: { link: "/seller/cable-store/" } }, "webProductHeading-1": { title: "Кабель" },
    } });
    const result = await readOzonCard({ source: "ozon", url, city: "Казань", sku: "123" }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.sellerId).toBeNull();
  });
  test("slug и отдельный numeric seller не объединяются без доказанной связи", async () => {
    const f = fixture({}, { widgetStates: {
      ...card().widgetStates, "webStickyProducts-1": { sku: "123", seller: { link: "/seller/cable-store/" } },
    } });
    expect((await readOzonCard(ref, f.io)).status).toBe("unrecognized");
  });
  test("rich-text названия характеристик сохраняют смысл и фильтрацию приватных полей", async () => {
    const f = fixture({}, { widgetStates: { ...card().widgetStates, "webShortCharacteristics-1": { characteristics: [
      { title: { textRs: [{ content: "Длина кабеля" }] }, values: [{ text: "0.25 м" }] },
      { title: { textRs: [{ content: "Коннектор 1" }] }, values: [{ text: "USB-C штекер" }] },
      { title: { textRs: [{ content: "Тип коннектора 2" }] }, values: [{ text: "USB-C штекер" }] },
      { title: { textRs: [{ content: "Артикул производителя" }] }, values: [{ text: "CBL-25" }] },
      { title: { textRs: [{ content: "Адрес доставки" }] }, values: [{ text: "PRIVATE_MARKER" }] },
    ] } } });
    f.useDom();
    const result = await readOzonCard(ref, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.offer).toMatchObject({ variant: "0.25 м", article: "CBL-25", city: null });
      const checked = verify(query, result.offer, result.offer, null);
      expect(checked.offer.variantDetails?.connectors).toEqual(["usb_c_male", "usb_c_male"]);
    }
    expect(JSON.stringify(result)).not.toContain("PRIVATE_MARKER");
  });
  for (const [gender, expected] of [["Штекер (male)", ["usb_c_male", "usb_c_male"]], ["Гнездо (female)", ["usb_c_female", "usb_c_female"]]] as const) test(`номерные connector части составляются внутри одного виджета ${gender}`, async () => {
    const f = fixture({}, { widgetStates: { ...card().widgetStates, "webShortCharacteristics-1": { characteristics: [
      { title: { textRs: [{ content: "Коннектор 1" }] }, values: [{ text: "USB Type-C" }] },
      { title: { textRs: [{ content: "Тип коннектора 1" }] }, values: [{ text: gender }] },
      { title: { textRs: [{ content: "Коннектор 2" }] }, values: [{ text: "USB Type-C" }] },
      { title: { textRs: [{ content: "Тип коннектора 2" }] }, values: [{ text: gender }] },
    ] } } });
    f.useDom();
    const result = await readOzonCard({ ...ref, variant: null }, f.io);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(withVariantDetails(result.offer).variantDetails?.connectors).toEqual([...expected]);
    expect(result.offer.evidence.filter(item => item.field === "connector1").map(item => item.value)).toEqual([gender === "Штекер (male)" ? "USB-C штекер" : "USB-C гнездо"]);
    expect(result.offer.evidence).toContainEqual(expect.objectContaining({ field: "Коннектор 1", value: "USB Type-C" }));
    expect(result.offer.evidence).toContainEqual(expect.objectContaining({ field: "Тип коннектора 1", value: gender }));
  });
  for (const mode of ["missing", "conflicting", "mixed_widgets", "wrong_type", "contradictory_gender"]) test(`неполные или конфликтующие connector части остаются неизвестными ${mode}`, async () => {
    const types = [1, 2].map(number => ({ name: `Коннектор ${number}`, values: [mode === "wrong_type" ? "USB Type-A" : "USB Type-C"] }));
    const genders = [1, 2].map(number => ({ name: `Тип коннектора ${number}`, values: [mode === "contradictory_gender" ? "Штекер (female)" : "Штекер (male)"] }));
    const first = [...types, ...(mode === "missing" || mode === "mixed_widgets" ? [] : genders)];
    if (mode === "conflicting") first.push({ name: "Тип коннектора 1", values: ["Гнездо (female)"] });
    const f = fixture({}, { widgetStates: { ...card().widgetStates,
      "webShortCharacteristics-1": { characteristics: first },
      ...(mode === "mixed_widgets" ? { "webShortCharacteristics-2": { characteristics: genders } } : {}),
    } });
    f.useDom();
    const result = await readOzonCard({ ...ref, variant: null }, f.io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(withVariantDetails(result.offer).variantDetails?.connectors).toBeNull();
  });
  test("unrecognized: неизвестная структура не означает пустую выдачу", async () => {
    const f = fixture({}, {});
    expect((await searchOzon(query, 1, f.io)).status).toBe("unrecognized");
    expect(f.calls.page.length).toBe(1);
  });
});
