import { expect, test } from "bun:test";
import type { PageData, PageRead, Query, ShoppingIO, Tool } from "../src/types.ts";
import { readPage } from "../src/browser.ts";
import { verify } from "../src/verify.ts";
import { runShopping } from "../src/runtime.ts";

const modulePath = new URL("../src/sources/yandex-market.ts", import.meta.url).pathname;
expect(await Bun.file(modulePath).exists(), "Адаптер Маркета должен быть доступен для проверки поведения").toBe(true);
// Динамическая загрузка проверяет границу нового модуля после явной проверки существования
const { searchMarket, readMarketCard } = await import(modulePath);
const origin = "https://market.yandex.ru";
const url = `${origin}/card/cable/123?sku=sku1&wareId=offer1&uniqueId=shop1`;
const query: Query = { text: "кабель", city: "Москва", requirements: [] };
const patch = (collections: object) => `<noframes data-apiary="patch">${JSON.stringify({ collections })}</noframes>`;
const zone = (extra: object = {}, link = url) => `<div title="a > b" data-zone-name="productSnippet" data-zone-data="${JSON.stringify({ type: "offer", oskuId: "123", marketSku: "sku1", wareId: "offer1", shopId: "shop1", title: "Кабель", price: 3000, additionalPrices: [{ priceType: "withDiscount", priceValue: 2200 }, { priceType: "yaBank", priceValue: 2000 }], ...extra }).replaceAll('"', "&quot;")}"><a href="${link.replaceAll("&", "&amp;")}">Кабель</a></div>`;
const card = (regular: number | null = 2300, extra: object = {}) => patch({
  allPrices: { a: { baobab: { productId: "123", skuId: "sku1", wareId: "offer1", supplierId: "shop1", ...extra } } },
  titleV2: { t: { title: "Кабель", vendor: { name: "Example" } } },
  shopInfo: { s: { shopId: "shop1" } },
  price: { p: { mainPrice: { subtype: "ya-card", price: { value: 2000 } }, oldPrices: [{ type: "withoutDiscount", price: { value: 3000 } }, ...(regular === null ? [] : [{ type: "regular", price: { value: regular } }])] } },
});
function http(body: string, page?: ShoppingIO["readPage"]): ShoppingIO {
  return {
    async readPublic(request) { return { status: "ok", body, url: request.url, checkedAt: "2027-01-01T00:00:00.000Z" }; },
    readPage: page ?? (async () => ({ status: "stopped", reason: "unsupported", evidence: [] })),
    async resumePage() { return { status: "stopped", reason: "unsupported", evidence: [] }; },
  };
}
// Подменена только граница DOM и инструмента, выполняется настоящий сериализованный экстрактор и транспорт
type CardView = { city?: string | null; disabled?: boolean; ariaDisabled?: boolean; missingButton?: boolean; offerUrl?: string; sku?: string; fee?: string | null; duplicateFee?: boolean; characteristics?: [string, string][]; duplicateCity?: boolean; duplicateProduct?: boolean; parent?: Record<string, string>; fieldsetDisabled?: boolean; unrelatedButton?: boolean; outsideMain?: boolean };

// Только граница DOM: селекторы обходят дерево, а не выбирают готовый ответ адаптера
class FixtureElement {
  parentElement: FixtureElement | null = null;
  declare open?: boolean;
  constructor(readonly tag: string, readonly attributes: Record<string, string> = {}, readonly children: (FixtureElement | string)[] = []) {
    for (const child of children) if (child instanceof FixtureElement) child.parentElement = this;
    if (tag === "dialog") Object.defineProperty(this, "open", { configurable: true, get: () => this.getAttribute("open") !== null });
  }
  get textContent(): string { return this.children.map(child => typeof child === "string" ? child : child.textContent).join(""); }
  get innerText(): string { return this.textContent; }
  getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
  private simple(selector: string): boolean {
    if (selector === ":modal") return false;
    if (selector === ":disabled") {
      if (!["button", "input", "select", "textarea", "fieldset"].includes(this.tag)) return false;
      if (this.getAttribute("disabled") !== null) return true;
      for (let parent = this.parentElement; parent; parent = parent.parentElement) {
        if (parent.tag !== "fieldset" || parent.getAttribute("disabled") === null) continue;
        const legend = parent.children.find(child => child instanceof FixtureElement && child.tag === "legend");
        let insideLegend = false;
        for (let node: FixtureElement | null = this; node && node !== parent; node = node.parentElement) if (node === legend) insideLegend = true;
        if (!insideLegend) return true;
      }
      return false;
    }
    const tag = selector.match(/^[a-z][\w-]*/i)?.[0];
    if (tag && this.tag !== tag.toLowerCase()) return false;
    const className = selector.replace(/\[[^\]]*\]/g, "").match(/\.([\w-]+)/)?.[1];
    if (className && !(this.getAttribute("class") ?? "").split(/\s+/).includes(className)) return false;
    for (const match of selector.matchAll(/\[([\w:-]+)(?:(\*?=)"([^"]*)")?\]/g)) {
      const actual = this.getAttribute(match[1]);
      if (actual === null) return false;
      if (match[2] === "=" && actual !== match[3]) return false;
      if (match[2] === "*=" && !actual.includes(match[3])) return false;
    }
    return true;
  }
  matches(selector: string): boolean {
    return selector.split(",").some(part => {
      const tokens = part.trim().match(/(?:\[[^\]]*\]|[^\s>])+|>/g) ?? [];
      const match = (node: FixtureElement | null, index: number): boolean => {
        if (!node || !node.simple(tokens[index])) return false;
        if (index === 0) return true;
        if (tokens[index - 1] === ">") return match(node.parentElement, index - 2);
        for (let parent = node.parentElement; parent; parent = parent.parentElement) if (match(parent, index - 1)) return true;
        return false;
      };
      return tokens.length > 0 && match(this, tokens.length - 1);
    });
  }
  closest(selector: string): FixtureElement | null {
    for (let node: FixtureElement | null = this; node; node = node.parentElement) if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector: string): FixtureElement[] {
    const result: FixtureElement[] = [];
    for (const child of this.children) if (child instanceof FixtureElement) {
      if (child.matches(selector)) result.push(child);
      result.push(...child.querySelectorAll(selector));
    }
    return result;
  }
  querySelector(selector: string): FixtureElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  getClientRects(): object[] {
    for (let node: FixtureElement | null = this; node; node = node.parentElement) {
      const style = Object.fromEntries((node.getAttribute("style") ?? "").split(";").map(item => item.split(":").map(value => value.trim())));
      if (node.getAttribute("hidden") !== null || style.display === "none" || (node.tag === "dialog" && node.getAttribute("open") === null && !style.display)) return [];
    }
    return [{}];
  }
  checkVisibility(options: { opacityProperty?: boolean; visibilityProperty?: boolean; contentVisibilityAuto?: boolean } = {}): boolean {
    for (let node: FixtureElement | null = this; node; node = node.parentElement) {
      if (node.getAttribute("hidden") !== null) return false;
      const style = Object.fromEntries((node.getAttribute("style") ?? "").split(";").map(item => item.split(":").map(value => value.trim())));
      if (node.tag === "dialog" && node.getAttribute("open") === null && !style.display) return false;
      if (style.display === "none" || style["content-visibility"] === "hidden") return false;
      if (options.opacityProperty && style.opacity === "0") return false;
      if (options.visibilityProperty && ["hidden", "collapse"].includes(style.visibility)) return false;
    }
    return true;
  }
}
const element = (tag: string, attributes: Record<string, string> = {}, ...children: (FixtureElement | string)[]) => new FixtureElement(tag, attributes, children);
function semanticView(view: CardView): FixtureElement[] {
  const buttonAttributes: Record<string, string> = { type: "button" };
  if (view.disabled) buttonAttributes.disabled = "";
  if (view.ariaDisabled) buttonAttributes["aria-disabled"] = "true";
  const purchase = element("fieldset", view.fieldsetDisabled ? { disabled: "" } : {}, ...view.missingButton ? [] : [element("button", buttonAttributes, "В корзину")]);
  const fees: FixtureElement[] = [];
  if (view.fee != null) fees.push(element("span", { "aria-label": "Все обязательные сборы" }, view.fee));
  if (view.duplicateFee) fees.push(element("span", { "aria-label": "Все обязательные сборы" }, "20 ₽"));
  const offer = element("section", { itemprop: "offers", itemscope: "", itemtype: "https://schema.org/Offer", itemid: view.offerUrl ?? url }, element("div", view.parent ?? {}, purchase), ...fees);
  const rows = (view.characteristics ?? [["Длина кабеля", "25 см"], ["Версия USB", "USB4"], ["Скорость передачи данных", "40 Гбит/с"], ["Разъем 1", "USB-C штекер"], ["Разъем 2", "USB-C штекер"]]).map(([field, value]) => element("div", {}, element("dt", {}, field), element("dd", {}, value)));
  const products = [element("article", { itemscope: "", itemtype: "https://schema.org/Product" }, element("meta", { itemprop: "sku", content: view.sku ?? "sku1" }), offer, element("dl", { "aria-label": "Характеристики" }, ...rows))];
  if (view.duplicateProduct) products.push(element("article", { itemscope: "", itemtype: "https://schema.org/Product" }));
  const cities: FixtureElement[] = [];
  if (view.city != null) cities.push(element("button", { "aria-label": "Город" }, view.city));
  if (view.duplicateCity && view.city != null) cities.push(element("button", { "aria-label": "Город" }, view.city));
  const nodes = [element("header", {}, ...cities), element(view.outsideMain ? "aside" : "main", {}, ...products)];
  if (view.unrelatedButton) nodes.push(element("aside", {}, element("button", {}, "В корзину")));
  return nodes;
}
function browserIO(collections: string, pageUrl = url, options: { drift?: boolean; forbidden?: boolean; initialOrigin?: string; body?: string; login?: boolean; toolDialog?: boolean; view?: CardView; nodes?: FixtureElement[]; requestedUrl?: string; capture?: (tool: Tool) => void } = {}): ShoppingIO {
  const names = ["get_server_version", "list_pages", "take_snapshot", "evaluate_script", "new_page", "close_page"];
  const grants = names.map(name => `mcp__chrome_devtools_${name}`);
  let opened = false;
  const envelope = (data: object, rawContent?: string) => ({ details: { structuredContent: { ...data, agentBrowser: { generation: "g1", structured: true, background: true, tools: grants } }, rawContent } });
  const tool: Tool = {};
  tool.mcp__chrome_devtools_get_server_version = async () => envelope({ upstreamVersion: "1.0.0", sourceCommit: "a".repeat(40), pluginVersion: "1.0.0-y.aaaaaaa", buildKind: "release" });
  tool.mcp__chrome_devtools_new_page = async request => { expect(request.url).toBe(options.requestedUrl ?? pageUrl); opened = true; return envelope({ createdPage: { id: 1, targetId: "t1" } }); };
  tool.mcp__chrome_devtools_list_pages = async () => envelope({ pages: opened ? [{ id: 1, targetId: "t1", url: pageUrl, ownership: { state: "self" }, ...options.toolDialog ? { dialog: { type: "alert" } } : {} }] : [] });
  tool.mcp__chrome_devtools_take_snapshot = async () => envelope({ snapshot: { id: "doc1", role: "RootWebArea", url: pageUrl } });
  tool.mcp__chrome_devtools_close_page = async () => { opened = false; return envelope({}); };
  tool.mcp__chrome_devtools_evaluate_script = async request => {
    let reads = 0;
    const location = { get origin() { if (options.initialOrigin) return options.initialOrigin; return options.drift && reads ? "https://example.org" : origin; }, href: pageUrl, pathname: new URL(pageUrl).pathname };
    const patches = [...collections.matchAll(/<noframes[^>]*>([\s\S]*?)<\/noframes>/g)].map(match => element("noframes", { "data-apiary": "patch" }, match[1]));
    const nodes = options.view ? semanticView(options.view) : [...options.nodes ?? []];
    if (options.login) nodes.push(element("form", { action: "https://passport.yandex.ru/auth" }));
    const body = element("body", {}, options.body ?? "", ...patches, ...nodes);
    const readDOM = () => { reads++; if (options.forbidden) throw new Error("Лишнее чтение страницы"); };
    const document = {
      get body() { readDOM(); return body; },
      querySelector(selector: string) { readDOM(); return body.querySelector(selector); },
      querySelectorAll(selector: string) { readDOM(); return body.querySelectorAll(selector); },
    };
    const result = new Function("document", "location", `return (${request.function})();`)(document, location);
    return envelope({}, `Script ran on page and returned:\n\`\`\`json\n${JSON.stringify(result)}\n\`\`\``);
  };
  options.capture?.(tool);
  return { ...http(""), readPage: <T extends PageData>(request: PageRead<T>) => readPage(tool, request) };
}

test("sameSkuTwoOffers сохраняет продавцов, wareId и исходные параметры", async () => {
  const result = await searchMarket(query, 1, http(zone() + zone({ wareId: "offer2", shopId: "shop2" }, `${origin}/card/cable/123?sku=sku1&wareId=offer2&uniqueId=shop2`)));
  expect(result.status).toBe("candidates");
  expect(result.offers.map(o => [o.sku, o.offerId, o.sellerId])).toEqual([["sku1", "offer1", "shop1"], ["sku1", "offer2", "shop2"]]);
  expect(result.offers[0].url).toBe(url);
  expect(result.offers[0].city).toBeNull();
});
test("regularPayOld отделяет обычную цену от Пэй и зачёркнутой", async () => {
  const result = await searchMarket(query, 1, http(zone()));
  expect(result.offers[0]?.priceKopecks).toBe(220000);
  expect(result.offers[0]?.conditionalPrice).toEqual({ kopecks: 200000, condition: "Оплата Яндекс Пэй" });
  expect(result.offers[0]?.feeKopecks).toBeNull();
});
test("payOnly не выдаёт Пэй за обычную цену", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва", sku: "sku1", sellerId: "shop1", offerId: "offer1" }, browserIO(card(null)));
  expect(result.status).toBe("ok");
  if (result.status === "ok") { expect(result.offer.priceKopecks).toBeNull(); expect(result.offer.conditionalPrice?.kopecks).toBe(200000); }
});
test("refreshedPrice подтверждает карточку браузером и берёт свежую обычную цену", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва", sku: "sku1", sellerId: "shop1", offerId: "offer1" }, browserIO(card()));
  expect(result.status).toBe("ok");
  if (result.status === "ok") { expect(result.offer.priceKopecks).toBe(230000); expect(result.offer.url).toBe(url); expect(result.offer.orderable).toBeNull(); }
});
test("anotherVariant не подтверждает соседний SKU", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва", sku: "sku1", sellerId: "shop1", offerId: "offer1" }, browserIO(card(2300, { skuId: "sku2" })));
  expect(result).toEqual({ status: "unrecognized", reason: "offer_identity_mismatch" });
});
test("смена продавца и wareId не подтверждает исходный оффер", async () => {
  for (const extra of [{ supplierId: "shop2" }, { wareId: "offer2" }]) {
    const result = await readMarketCard({ source: "yandex_market", url, city: "Москва", sku: "sku1", sellerId: "shop1", offerId: "offer1" }, browserIO(card(2300, extra)));
    expect(result).toEqual({ status: "unrecognized", reason: "offer_identity_mismatch" });
  }
});
test("emptyVsChallenge отличает пустоту, капчу и нераспознанную страницу", async () => {
  expect((await searchMarket(query, 1, http(patch({ visibleSearchResult: { main: { total: 0 } } })))).status).toBe("empty");
  expect((await searchMarket(query, 1, http("SmartCaptcha Попробуйте сформулировать запрос"))).status).toBe("manual_check");
  expect((await searchMarket(query, 1, http("<div id='captchaService'></div>"))).status).toBe("manual_check");
});
test("SSR сохраняет cart price, ссылку и штатную пагинацию", async () => {
  const collections = { widgets: { lazy: { random: { options: { collections: {
    productShowPlace: { p: { productId: "123", productSnippetId: "prime-offer1", urls: { direct: url } } },
    productSnippet: { "prime-offer1": { productPayload: { title: { value: "Кабель" }, cartButton: { price: { valueFmt: "2 200" } } }, baobabPayload: { wareId: "offer1", shopId: "shop1", marketSku: "sku1" } } },
    offer: { offer1: { skuId: "sku1", supplierId: "shop1", price: { value: 3000 }, delivery: { inStock: true } } },
    visibleSearchResult: { r: { hasNextPage: true } },
  } } } } } };
  const result = await searchMarket(query, 1, http(`<noframes data-apiary="patch">${JSON.stringify(collections)}</noframes>`));
  expect(result.offers[0]?.priceKopecks).toBe(220000);
  expect(result.offers[0]?.inStock).toBe(true);
  expect(result.hasNextPage).toBe(true);
});
test("runtime не тратит пять карточек на известный неверный variant", async () => {
  const productShowPlace: Record<string, unknown> = {};
  const productSnippet: Record<string, unknown> = {};
  const offer: Record<string, unknown> = {};
  for (let index = 0; index < 6; index++) {
    const id = index === 5 ? "offer1" : `white${index}`;
    const link = url.replace("offer1", id);
    productShowPlace[id] = { productId: "123", productSnippetId: `prime-${id}`, urls: { direct: link } };
    productSnippet[`prime-${id}`] = { productPayload: { title: { value: "Acme C20" } }, baobabPayload: { wareId: id, shopId: "shop1", marketSku: "sku1" } };
    offer[id] = { skuId: "sku1", supplierId: "shop1", variant: index === 5 ? "чёрный" : "белый" };
  }
  const listing = patch({ productShowPlace, productSnippet, offer });
  const body = patch({
    allPrices: { a: { baobab: { productId: "123", skuId: "sku1", wareId: "offer1", supplierId: "shop1" } } },
    titleV2: { t: { title: "Acme C20", variant: "чёрный" } },
    shopInfo: { s: { shopId: "shop1" } },
    offer: { offer1: { productId: "123", skuId: "sku1", wareId: "offer1", supplierId: "shop1", delivery: { inStock: true } } },
    price: { p: { oldPrices: [{ type: "regular", price: { value: 2300 } }] } },
  });
  const cardTools = new Map<string, Tool>();
  for (let index = 0; index < 6; index++) {
    const id = index === 5 ? "offer1" : `white${index}`;
    const link = url.replace("offer1", id);
    const content = body.replaceAll("offer1", id).replaceAll("чёрный", index === 5 ? "чёрный" : "белый");
    browserIO(content, link, { view: { city: "Москва", fee: "0 ₽", offerUrl: link }, capture: value => { cardTools.set(link, value); } });
  }
  let active = cardTools.get(url)!;
  const opened: string[] = [];
  const tool: Tool = Object.fromEntries(Object.keys(active).map(name => [name, async (args: Record<string, unknown>) => {
    if (name === "mcp__chrome_devtools_new_page") {
      opened.push(String(args.url));
      active = cardTools.get(String(args.url))!;
    }
    return active[name]!(args);
  }]));
  const saved = globalThis.fetch;
  const reads: string[] = [];
  globalThis.fetch = (async input => { reads.push(String(input)); return new Response(listing); }) as typeof fetch;
  try {
    const result = await runShopping(tool, { text: "Acme C20", city: "Москва", sources: ["yandex_market"], requirements: [{ field: "variant", value: "чёрный" }], selection: { kind: "product", models: ["Acme C20"] } });
    expect(result.coverage[0]).toMatchObject({ candidates: 6, checkedCards: 1, limited: false });
    expect(result.comparison.available.map(item => item.offer.offerId)).toEqual(["offer1"]);
    expect(opened).toEqual([url]);
    expect(reads).toHaveLength(1);
  } finally { globalThis.fetch = saved; }
});
test("Market сохраняет наблюдаемое продолжение на второй странице", async () => {
  const body = patch({ productShowPlace: { p: { productId: "123", productSnippetId: "prime-offer1", urls: { direct: url } } }, productSnippet: { "prime-offer1": { productPayload: { title: { value: "Кабель" } }, baobabPayload: { wareId: "offer1", shopId: "shop1", marketSku: "sku1" } } }, visibleSearchResult: { r: { hasNextPage: true } } });
  expect((await searchMarket(query, 2, http(body))).hasNextPage).toBe(true);
  expect((await searchMarket(query, 3, { ...http(body), async readPublic() { throw new Error("Третья страница запрещена до транспорта"); } })).status).toBe("blocked");
});
test("повреждённые JSON-узлы не скрывают соседнее корректное предложение", async () => {
  const body = '<noframes data-apiary="patch">null</noframes><div data-zone-name="productSnippet" data-zone-data="null"></div>' + zone();
  const result = await searchMarket(query, 1, http(body));
  expect(result.status).toBe("candidates");
  expect(result.offers[0]?.priceKopecks).toBe(220000);
});
test("неоднозначная цена и потерянная скидка остаются неизвестными", async () => {
  for (const extra of [ { additionalPrices: [{ priceType: "withDiscount", priceValue: "1 999 2 999" }] }, { featureBadges: [{ badgeType: "DiscountTokenType" }], additionalPrices: [] } ]) {
    const result = await searchMarket(query, 1, http(zone(extra)));
    expect(result.status).toBe("candidates");
    expect(result.offers[0]?.priceKopecks).toBeNull();
  }
});
test("origin drift останавливает сериализованный скрипт до возврата товаров", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(card(), url, { drift: true }));
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") expect(result.reason).toBe("origin_changed");
});
test("противоречие ref и параметров исходной ссылки не подтверждает соседний вариант", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва", sku: "sku2" }, browserIO(card(2300, { skuId: "sku2" })));
  expect(result).toEqual({ status: "unrecognized", reason: "offer_identity_mismatch" });
});
test("чужой origin не читает DOM даже до первого поля", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(card(), url, { initialOrigin: "https://example.org", forbidden: true }));
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") expect(result.reason).toBe("origin_changed");
});
test("капча в браузере приостанавливает выдачу раньше пустоты", async () => {
  const searchUrl = `${origin}/search?text=%D0%BA%D0%B0%D0%B1%D0%B5%D0%BB%D1%8C&page=1`;
  const result = await searchMarket(query, 1, { ...http("<main></main>"), readPage: browserIO("", searchUrl, { body: "SmartCaptcha Попробуйте сформулировать запрос" }).readPage });
  expect(result.status).toBe("manual_check");
  expect(result.paused?.reason).toBe("captcha");
  expect(result.offers).toEqual([]);
});
test("вход в HTTP-странице имеет приоритет над товарными блоками", async () => {
  const result = await searchMarket(query, 1, { ...http('<form action="https://passport.yandex.ru/auth"></form>' + zone()), async readPage() { throw new Error("После входа HTTP повтор запрещён"); } });
  expect(result.status).toBe("manual_check");
  expect(result.reasons).toEqual(["login"]);
});
test("ссылка вне зоны товара не становится прямой ссылкой оффера", async () => {
  const body = zone().replace(/<a[\s\S]*?<\/a>/, "") + `<a href="${url}">Рекомендация</a>`;
  const result = await searchMarket(query, 1, http(body));
  expect(result.offers).toEqual([]);
});
test("текст пустоты в script и template не скрывает корректный товар", async () => {
  for (const prefix of ['<script type="application/json">{"emptyMessage":"Попробуйте сформулировать запрос"}</script>', '<template>Попробуйте сформулировать запрос</template>', '<aside>Попробуйте сформулировать запрос</aside>']) {
    const result = await searchMarket(query, 1, http(prefix + zone()));
    expect(result.status).toBe("candidates");
    expect(result.offers[0]?.priceKopecks).toBe(220000);
  }
});
test("нулевой total основной SSR-выдачи важнее рекомендаций", async () => {
  const result = await searchMarket(query, 1, http(patch({ visibleSearchResult: { main: { total: 0 } } }) + zone()));
  expect(result.status).toBe("empty");
  expect(result.offers).toEqual([]);
});
for (const subtype of [undefined, "installment"]) test(`mainPrice ${subtype ?? "без subtype"} не выдумывает оплату Пэй`, async () => {
  const body = card().replace('"subtype":"ya-card",', subtype === undefined ? "" : '"subtype":"installment",');
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(body));
  expect(result.status).toBe("ok");
  if (result.status === "ok") {
    expect(result.offer.priceKopecks).toBe(230000);
    expect(result.offer.conditionalPrice).toBeNull();
  }
});
test("все свойства карточки связаны с основным оффером независимо от порядка записей", async () => {
  const a = { productId: "123", skuId: "sku1", wareId: "offer1", supplierId: "shop1" };
  const b = { productId: "123", skuId: "sku1", wareId: "offer2", supplierId: "shop2" };
  for (const reverse of [false, true]) {
    const prices = [
      ["a", { baobab: a, mainPrice: { subtype: "ya-card", price: { value: 2000 } }, oldPrices: [{ type: "regular", price: { value: 2300 } }] }],
      ["b", { baobab: b, mainPrice: { subtype: "ya-card", price: { value: 1000 } }, oldPrices: [{ type: "regular", price: { value: 1200 } }] }],
    ] as const;
    const titles = [
      ["a", { baobab: a, title: "Кабель A", vendor: { name: "Brand A" }, article: "A-25", model: "A", variant: "25 см" }],
      ["b", { baobab: b, title: "Кабель B", vendor: { name: "Brand B" }, article: "B-20", model: "B", variant: "20 см" }],
    ] as const;
    const body = patch({ allPrices: { a: { baobab: a }, b: { baobab: b } }, price: Object.fromEntries(reverse ? [...prices].reverse() : prices), titleV2: Object.fromEntries(reverse ? [...titles].reverse() : titles), shopInfo: { b: { ...b, shopId: "shop2" }, a: { ...a, shopId: "shop1" } } });
    const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(body));
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect([result.offer.sellerId, result.offer.offerId, result.offer.priceKopecks, result.offer.conditionalPrice?.kopecks]).toEqual(["shop1", "offer1", 230000, 200000]);
      expect([result.offer.title, result.offer.manufacturer, result.offer.article, result.offer.model, result.offer.variant]).toEqual(["Кабель A", "Brand A", "A-25", "A", "25 см"]);
    }
  }
});
test("непривязанные цены нескольких офферов не попадают в основной оффер", async () => {
  const a = { productId: "123", skuId: "sku1", wareId: "offer1", supplierId: "shop1" };
  const b = { productId: "123", skuId: "sku1", wareId: "offer2", supplierId: "shop2" };
  const body = patch({ allPrices: { a: { baobab: a }, b: { baobab: b } }, titleV2: { a: { baobab: a, title: "Кабель A" } }, price: { b: { oldPrices: [{ type: "regular", price: { value: 1200 } }] }, a: { oldPrices: [{ type: "regular", price: { value: 2300 } }] } } });
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(body));
  expect(result.status).toBe("ok");
  if (result.status === "ok") { expect(result.offer.priceKopecks).toBeNull(); expect(result.offer.conditionalPrice).toBeNull(); }
});
test("запись цены с другим продавцом не связывается даже при единственном allPrices", async () => {
  const body = card().replace('"p":{', '"p":{"supplierId":"shop2",');
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(body));
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer.priceKopecks).toBeNull();
});
test("непривязанное название другого варианта не подтверждает основную карточку", async () => {
  const body = card().replace('"t":{', '"t":{"skuId":"sku2",');
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(body));
  expect(result.status).toBe("unrecognized");
});
const cableQuery: Query = { text: "кабель", city: "Москва", requirements: [], variantRequirements: { lengthMm: { min: 200, max: 250 }, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"] } };
const stockedCard = () => card() + patch({ offer: { offer1: { productId: "123", skuId: "sku1", wareId: "offer1", supplierId: "shop1", delivery: { inStock: true } } } });
for (const cable of [true, false]) test(`runShopping подтверждает точный оффер без текстового variant: ${cable}`, async () => {
  let tool!: Tool;
  browserIO(stockedCard(), url, { capture: value => { tool = value; }, view: { city: "Москва", characteristics: cable ? undefined : [["Цвет товара", "Чёрный"], ["Адрес доставки", "PRIVATE_MARKER"], ["Email", "PRIVATE_MARKER"], ["Account", "PRIVATE_MARKER"]] } });
  const result = await runShopping(tool, { url, city: "Москва", requirements: cable ? [] : [{ field: "Цвет товара", value: "Чёрный" }], variantRequirements: cable ? cableQuery.variantRequirements : undefined });
  expect(result.comparison.available.length).toBe(1);
  expect(result.comparison.available[0]?.offer.variant).toBeNull();
  if (cable) expect(result.comparison.available[0]?.offer.variantDetails?.lengthMm).toBe(250);
  else expect(result.comparison.available[0]?.offer.evidence).toContainEqual(expect.objectContaining({ field: "Цвет товара", value: "Чёрный" }));
  expect(JSON.stringify(result)).not.toContain("PRIVATE_MARKER");
});
test("семантическая основная карточка подтверждает кабель через настоящий verify без сертификации", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(stockedCard(), url, { view: { city: "Москва", fee: "0 ₽" } }));
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  const verified = verify(cableQuery, result.offer, result.offer, null);
  expect(verified.status).toBe("confirmed");
  expect(verified.reasons).toEqual([]);
  expect(verified.offer.variantDetails).toMatchObject({ lengthMm: 250, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"] });
  expect(result.offer.feeKopecks).toBe(0);
  expect(result.offer).toMatchObject({ sku: "sku1", sellerId: "shop1", offerId: "offer1", priceKopecks: 230000, inStock: true, city: "Москва", orderable: true });
});
for (const view of [
  { city: "Москва", disabled: true }, { city: "Москва", ariaDisabled: true }, { city: "Москва", missingButton: true },
  { city: "Москва", offerUrl: `${origin}/card/cable/123?sku=sku1&wareId=offer2&uniqueId=shop2` },
  { city: "Москва", sku: "sku2" }, { city: "Москва", duplicateProduct: true }, { city: null },
  { city: "Москва", duplicateCity: true }, { city: "Москва, улица Примерная 1" },
  { city: "Москва", characteristics: [["Длина кабеля", "25 см"]] as [string, string][] },
  { city: "Москва", characteristics: [["Длина кабеля", "25 см"], ["Длина кабеля", "1 м"]] as [string, string][] },
]) test(`неполная или чужая семантика не подтверждает кабель ${JSON.stringify(view)}`, async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(stockedCard(), url, { view }));
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(verify(cableQuery, result.offer, result.offer, null).status).not.toBe("confirmed");
  expect(result.offer.feeKopecks).toBeNull();
  if (view.city?.includes("улица")) expect(result.offer.city).toBeNull();
});
for (const view of [
  { fieldsetDisabled: true }, { parent: { inert: "" } }, { parent: { "aria-disabled": "true" } },
  { parent: { hidden: "" } }, { parent: { "aria-hidden": "true" } },
  { parent: { style: "display: none" } }, { parent: { style: "visibility: hidden" } },
  { parent: { style: "opacity: 0" } }, { parent: { style: "content-visibility: hidden" } },
]) test(`недоступный родитель покупки не подтверждает заказ ${JSON.stringify(view)}`, async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(stockedCard(), url, { view: { city: "Москва", ...view } }));
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer.orderable).not.toBe(true);
  expect(verify(cableQuery, result.offer, result.offer, null).status).not.toBe("confirmed");
});
for (const view of [{ missingButton: true, unrelatedButton: true }, { outsideMain: true }]) test(`посторонняя область не заменяет первичную покупку ${JSON.stringify(view)}`, async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(stockedCard(), url, { view: { city: "Москва", ...view } }));
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(verify(cableQuery, result.offer, result.offer, null).status).not.toBe("confirmed");
});
test("посторонняя кнопка не мешает единственной первичной покупке", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(stockedCard(), url, { view: { city: "Москва", unrelatedButton: true } }));
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(verify(cableQuery, result.offer, result.offer, null).status).toBe("confirmed");
});
test("одна семантическая разметка без первичного SSR не создаёт оффер", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO("", url, { view: { city: "Москва" } }));
  expect(result.status).toBe("unrecognized");
});
test("явный сбор не становится бесплатным, а отсутствие сбора остаётся неизвестным", async () => {
  for (const [fee, expected] of [["15,50 ₽", 1550], ["Бесплатная доставка", null], [null, null]] as const) {
    const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(stockedCard(), url, { view: { city: "Москва", fee } }));
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.offer.feeKopecks).toBe(expected);
  }
});
test("семейная ссылка без идентификаторов оффера не привязывает кнопку к продавцу", async () => {
  const familyUrl = `${origin}/card/cable/123`;
  const result = await readMarketCard({ source: "yandex_market", url: familyUrl, city: "Москва" }, browserIO(stockedCard(), familyUrl, { view: { city: "Москва", offerUrl: familyUrl } }));
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(verify(cableQuery, result.offer, result.offer, null).status).not.toBe("confirmed");
});
test("несогласованные обязательные сборы не становятся известным итогом", async () => {
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(stockedCard(), url, { view: { city: "Москва", fee: "0 ₽", duplicateFee: true } }));
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer.feeKopecks).toBeNull();
});
for (const stock of [true, false]) test(`наличие ${stock} берётся из delivery только выбранного оффера`, async () => {
  const a = { productId: "123", skuId: "sku1", wareId: "offer1", supplierId: "shop1" };
  const b = { productId: "123", skuId: "sku1", wareId: "offer2", supplierId: "shop2" };
  const body = card() + patch({ offer: { offer2: { ...b, delivery: { inStock: !stock } }, offer1: { ...a, delivery: { inStock: stock } } } });
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(body));
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer.inStock).toBe(stock);
  expect(result.offer.orderable).toBeNull();
  expect(verify(query, result.offer, result.offer, null).status).toBe(stock ? "insufficient_data" : "rejected");
});
for (const identity of [{ productId: "123", skuId: "sku1", wareId: "offer2", supplierId: "shop2" }, {}]) test("чужое или непривязанное наличие не подтверждает выбранный оффер", async () => {
  const body = card() + patch({ offer: { offer2: { ...identity, delivery: { inStock: true } } } });
  const result = await readMarketCard({ source: "yandex_market", url, city: "Москва" }, browserIO(body));
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer.inStock).toBeNull();
  expect(verify(query, result.offer, result.offer, null).status).toBe("insufficient_data");
});
for (const reason of ["http_403", "http_429", "redirect"]) test(`HTTP ${reason} не повторяется браузером`, async () => {
  const io: ShoppingIO = { ...http(""), async readPublic() { return { status: "blocked", reason }; }, async readPage() { throw new Error("После блокировки повтор запрещён"); } };
  const result = await searchMarket(query, 1, io);
  expect(result.status).toBe("blocked");
  expect(result.reasons).toEqual([reason]);
});
test("смена HTTP URL не повторяется браузером", async () => {
  const io: ShoppingIO = { ...http(""), async readPublic() { return { status: "ok", url: `${origin}/search?text=other`, body: zone(), checkedAt: "2027-01-01T00:00:00.000Z" }; }, async readPage() { throw new Error("После смены адреса повтор запрещён"); } };
  const result = await searchMarket(query, 1, io);
  expect(result.status).toBe("blocked");
  expect(result.reasons).toEqual(["redirect"]);
});
test("HTTP captcha не повторяется браузером", async () => {
  const result = await searchMarket(query, 1, { ...http("SmartCaptcha" + zone()), async readPage() { throw new Error("После капчи повтор запрещён"); } });
  expect(result.status).toBe("manual_check");
  expect(result.reasons).toEqual(["captcha"]);
  expect(result.offers).toEqual([]);
});
const liveWare = "Abcdefghijklmnopqr_-12";
const liveUrl = `${origin}/card/cable/123?do-waremd5=${liveWare}&nid=456`;
type LiveView = { payload?: object; product?: object; sale?: object; region?: number; duplicateProduct?: boolean; duplicatePrimary?: boolean; button?: Record<string, string>; missingButton?: boolean; extraPrices?: object[]; stickyPayload?: object };
function liveView(view: LiveView = {}): FixtureElement[] {
  const product = { "@type": "Product", sku: "sku1", name: "Кабель", brand: { "@type": "Brand", name: "Example" }, offers: { "@type": "Offer", url: liveUrl, availability: "https://schema.org/InStock", price: "2300", priceCurrency: "RUB", ...view.sale }, ...view.product };
  const primary = (extra: object = {}) => element("section", { "data-zone-name": "productSnippet", "data-zone-data": JSON.stringify({ price: 2300, wareId: liveWare, shopId: "shop1", marketSku: "sku1", oskuId: "123", shopSku: "merchant-sku", additionalPrices: view.extraPrices ?? [{ priceType: "withDiscount", priceValue: 2300 }, { priceType: "yaBank", priceValue: 2000 }], ...view.payload, ...extra }) }, element("div", { "data-auto": "default-offer-actions" }, ...view.missingButton ? [] : [element("button", { "data-auto": "default-offer-buy-now-button", ...view.button }, "Купить сейчас")]));
  return [element("script", { type: "application/ld+json" }, JSON.stringify(product)), ...view.duplicateProduct ? [element("script", { type: "application/ld+json" }, JSON.stringify(product))] : [], element("main", {}, primary(), ...view.duplicatePrimary ? [primary(view.stickyPayload)] : []), element("aside", { "data-zone-name": "productSnippet", "data-zone-data": JSON.stringify({ price: 1, wareId: "neighbor", shopId: "shop2", marketSku: "sku2" }) }, element("button", {}, "Купить сейчас")), element("div", { "data-zone-name": "deliveryPoint", "data-zone-data": JSON.stringify({ regionId: view.region ?? 213, address: "PRIVATE_MARKER" }) })];
}
async function readLive(view: LiveView = {}, ref: object = {}) {
  return readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва", ...ref }, browserIO("", liveUrl, { nodes: liveView(view) }));
}
test("живая первичная карточка связывает JSON-LD SKU, ware и продавца без соседей", async () => {
  const result = await readLive();
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer).toMatchObject({ url: liveUrl, productId: "123", sku: "sku1", offerId: liveWare, sellerId: "shop1", title: "Кабель", manufacturer: "Example", priceKopecks: 230000, city: "Москва", orderable: true, inStock: null, feeKopecks: null });
  expect(result.offer.conditionalPrice).toEqual({ kopecks: 200000, condition: "Оплата Яндекс Пэй" });
  expect(JSON.stringify(result)).not.toContain("PRIVATE_MARKER");
});
for (const view of [
  { payload: { wareId: "neighbor" } }, { payload: { marketSku: "sku2" } }, { payload: { oskuId: "999" } },
  { sale: { url: `${origin}/card/cable/123?do-waremd5=Zbcdefghijklmnopqr_-12&nid=456` } },
  { duplicateProduct: true }, { duplicatePrimary: true, stickyPayload: { shopId: "shop2" } },
]) test(`конфликт живых якорей не подтверждает оффер ${JSON.stringify(view)}`, async () => {
  expect((await readLive(view)).status).toBe("unrecognized");
});
test("одинаковый липкий оффер не делает первичный неоднозначным и LD цена не заменяет цену продавца", async () => {
  const result = await readLive({ duplicatePrimary: true, sale: { price: "479" } });
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer.priceKopecks).toBe(230000);
});
test("отсутствующая первичная кнопка не заменяется соседней", async () => {
  const result = await readLive({ missingButton: true });
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer.orderable).toBeNull();
});
test("нетипизированные цены не заимствуются из JSON-LD", async () => {
  const result = await readLive({ extraPrices: [], sale: { price: "479" } });
  expect(result.status).toBe("ok");
  if (result.status === "ok") {
    expect(result.offer.priceKopecks).toBeNull();
    expect(result.offer.conditionalPrice).toBeNull();
  }
});
test("живой ref не подменяет продавца", async () => {
  expect((await readLive({}, { sellerId: "shop2" })).status).toBe("unrecognized");
});
for (const button of [{ disabled: "" }, { "aria-disabled": "true" }, { hidden: "" }]) test(`живая недоступная покупка не подтверждает заказ ${JSON.stringify(button)}`, async () => {
  const result = await readLive({ button });
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer.orderable).not.toBe(true);
});
test("живая неоднозначная цена и неизвестный регион не становятся подтверждением", async () => {
  const result = await readLive({ region: 2, sale: { price: "2200" }, extraPrices: [{ priceType: "yaBank", priceValue: 2000 }, { priceType: "yaBank", priceValue: 1900 }] });
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer.priceKopecks).toBeNull();
  expect(result.offer.conditionalPrice).toBeNull();
  expect(result.offer.city).toBeNull();
});
test("поиск не смешивает do-waremd5 соседнего оффера с payload", async () => {
  const result = await searchMarket(query, 1, http(zone({ wareId: "neighbor" }, liveUrl)));
  expect(result.offers).toEqual([]);
});
for (const options of [{ body: "SmartCaptcha" }, { login: true }]) test(`живая блокировка имеет приоритет над первичным оффером ${JSON.stringify(options)}`, async () => {
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO("", liveUrl, { nodes: liveView(), ...options }));
  expect(result.status).toBe("paused");
});
test("поиск сохраняет do-waremd5 и nid без реконструкции", async () => {
  const result = await searchMarket(query, 1, http(zone({ wareId: liveWare }, liveUrl)));
  expect(result.offers[0]?.url).toBe(liveUrl);
});
for (const requestedUrl of [
  `${origin}/card/cable/123?do-waremd5=${liveWare}`,
  `${origin}/card/cable/123?nid=456&do-waremd5=${liveWare}`,
  `${origin}/card/cable/123`,
  `${origin}/card/cable/123?wareId=${liveWare}`,
]) test(`первое разрешённое прибытие сохраняет исходную ссылку и доказательства ${requestedUrl}`, async () => {
  const result = await readMarketCard({ source: "yandex_market", url: requestedUrl, city: "Москва", offerId: liveWare }, browserIO("", liveUrl, { requestedUrl, nodes: liveView() }));
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer.url).toBe(requestedUrl);
  expect(result.offer.offerId).toBe(liveWare);
  expect(result.offer.evidence.every(entry => entry.url === requestedUrl)).toBe(true);
});
test("исходный do-waremd5 связывает прибытие без дополнительного ref.offerId", async () => {
  const requestedUrl = `${origin}/card/cable/123?do-waremd5=${liveWare}`;
  const result = await readMarketCard({ source: "yandex_market", url: requestedUrl, city: "Москва" }, browserIO("", liveUrl, { requestedUrl, nodes: liveView() }));
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer.url).toBe(requestedUrl);
});
test("канонизация без исходной идентичности не придумывает выбранный оффер", async () => {
  const requestedUrl = `${origin}/card/cable/123`;
  const result = await readMarketCard({ source: "yandex_market", url: requestedUrl, city: "Москва" }, browserIO("", liveUrl, { requestedUrl, nodes: liveView() }));
  expect(result.status).toBe("unrecognized");
});
for (const requestedUrl of [
  `${origin}/card/cable/123?do-waremd5=Zbcdefghijklmnopqr_-12`,
  `${origin}/card/cable/123?do-waremd5=${liveWare}&nid=999`,
]) test(`канонизация не заменяет оффер или исходный nid ${requestedUrl}`, async () => {
  const result = await readMarketCard({ source: "yandex_market", url: requestedUrl, city: "Москва", offerId: liveWare }, browserIO("", liveUrl, { requestedUrl, nodes: liveView() }));
  expect(result.status).not.toBe("ok");
});
test("товарный JSON-LD без query подтверждает только товар а первичный snippet связывает оффер", async () => {
  const result = await readLive({ sale: { url: `${origin}/card/cable/123`, price: "479" } });
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer.priceKopecks).toBe(230000);
});
test("поиск и живая карточка связывают supplierId при общем shopId и пустом query JSON-LD", async () => {
  for (const sellerId of ["supplier1", "supplier2"]) {
    const listing = await searchMarket(query, 1, http(zone({ wareId: liveWare, shopId: "431782", supplierId: sellerId }, liveUrl)));
    expect(listing.offers[0]?.sellerId).toBe(sellerId);
    const candidate = listing.offers[0];
    expect(candidate).toBeDefined();
    if (!candidate) continue;
    const result = await readMarketCard({ ...candidate, city: "Москва", sellerId }, browserIO("", liveUrl, { nodes: liveView({ sale: { url: `${origin}/card/cable/123`, price: "479" }, payload: { shopId: "431782", supplierId: sellerId } }) }));
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.offer.sellerId).toBe(sellerId);
      expect(result.offer.priceKopecks).toBe(230000);
      expect(result.offer.sku).toBe("sku1");
      expect(result.offer.offerId).toBe(liveWare);
    }
  }
});
for (const view of [
  { sale: { url: `${origin}/card/other/999` } },
  { sale: { url: `${origin}/card/cable/123?sku=sku2` } },
  { sale: { url: `${origin}/card/cable/123?uniqueId=supplier2` } },
  { sale: { url: `https://example.org/card/cable/123` } },
  { duplicatePrimary: true, stickyPayload: { supplierId: "supplier2" } },
  { payload: { supplierId: "" } },
]) test(`конфликт товарного JSON-LD или supplierId не подтверждает карточку ${JSON.stringify(view)}`, async () => {
  const result = await readLive({ ...view, payload: { supplierId: "supplier1", ...view.payload } }, { sellerId: "supplier1" });
  expect(result.status).toBe("unrecognized");
});
test("положительно скрытый немодальный шаблон не блокирует живую карточку", async () => {
  const hidden = element("div", { role: "dialog", style: "display:block;opacity:0" });
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO("", liveUrl, { nodes: [...liveView(), hidden] }));
  expect(result.status).toBe("ok");
});
for (const dialog of [
  element("div", { role: "dialog" }),
  element("div", { role: "dialog", "aria-modal": "true", hidden: "" }),
  element("div", { role: "dialog", "aria-modal": "unknown", hidden: "" }),
  element("dialog", { role: "dialog", hidden: "" }),
  Object.assign(element("div", { role: "dialog", hidden: "" }), { checkVisibility() { throw new Error("Нет подтверждения видимости"); } }),
  element("div", { role: "alertdialog", hidden: "" }),
  element("dialog", { hidden: "" }),
  Object.assign(element("div", { role: "dialog", hidden: "" }), { checkVisibility: undefined }),
]) test(`видимый модальный или неопределённый диалог останавливает чтение ${JSON.stringify(dialog.attributes)}`, async () => {
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO("", liveUrl, { nodes: [...liveView(), element("div", { role: "dialog", hidden: "" }), dialog as FixtureElement] }));
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") expect(result.reason).toBe("uncertain_outcome");
});
for (const attributes of [{}, { style: "display:none" }, { hidden: "" }]) test(`закрытый нативный шаблон в header не блокирует живой оффер ${JSON.stringify(attributes)}`, async () => {
  const header = element("header", {}, element("dialog", attributes));
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO("", liveUrl, { nodes: [...liveView(), header] }));
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer).toMatchObject({ offerId: liveWare, sellerId: "shop1", sku: "sku1", priceKopecks: 230000, orderable: true });
});
const uncertainNativeDialogs: [string, (dialog: FixtureElement) => void][] = [
  ["открыт", dialog => { dialog.attributes.open = ""; }],
  ["нет свойства open", dialog => { delete dialog.open; }],
  ["open не boolean", dialog => { Object.defineProperty(dialog, "open", { value: null }); }],
  ["role dialog", dialog => { dialog.attributes.role = "dialog"; }],
  ["role alertdialog", dialog => { dialog.attributes.role = "alertdialog"; }],
  ["неоднозначный role", dialog => { dialog.attributes.role = ""; }],
  ["aria-modal true", dialog => { dialog.attributes["aria-modal"] = "true"; }],
  ["aria-modal false", dialog => { dialog.attributes["aria-modal"] = "false"; }],
  ["неоднозначный aria-modal", dialog => { dialog.attributes["aria-modal"] = "unknown"; }],
  ["modal", dialog => {
    const matches = dialog.matches.bind(dialog);
    dialog.matches = selector => selector === ":modal" || matches(selector);
  }],
  ["неизвестный modal", dialog => {
    const matches = dialog.matches.bind(dialog);
    Object.assign(dialog, { matches(selector: string) { return selector === ":modal" ? undefined : matches(selector); } });
  }],
  ["проверка modal бросает", dialog => {
    const matches = dialog.matches.bind(dialog);
    dialog.matches = selector => { if (selector === ":modal") throw new Error("Нет подтверждения модальности"); return matches(selector); };
  }],
  ["не подтверждён native dialog", dialog => {
    const matches = dialog.matches.bind(dialog);
    dialog.matches = selector => selector !== "dialog" && matches(selector);
  }],
  ["есть прямоугольник при opacity 0", dialog => { dialog.attributes.style = "display:block;opacity:0"; }],
  ["нет проверки прямоугольников", dialog => { Object.assign(dialog, { getClientRects: undefined }); }],
  ["неизвестное число прямоугольников", dialog => { Object.assign(dialog, { getClientRects: () => ({}) }); }],
  ["проверка прямоугольников бросает", dialog => { dialog.getClientRects = () => { throw new Error("Нет подтверждения геометрии"); }; }],
  ["видим", dialog => { dialog.checkVisibility = () => true; }],
  ["нет проверки видимости", dialog => { Object.assign(dialog, { checkVisibility: undefined }); }],
  ["неизвестная видимость", dialog => { Object.assign(dialog, { checkVisibility: () => undefined }); }],
  ["проверка видимости бросает", dialog => { dialog.checkVisibility = () => { throw new Error("Нет подтверждения видимости"); }; }],
];
for (const [name, change] of uncertainNativeDialogs) test(`нативный диалог без полного доказательства закрытого шаблона останавливает чтение: ${name}`, async () => {
  const dialog = element("dialog", { style: "display:none" });
  change(dialog);
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO("", liveUrl, { nodes: [...liveView(), element("header", {}, dialog)] }));
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") expect(result.reason).toBe("uncertain_outcome");
});
test("закрытый нативный диалог вне header не считается подтверждённым шаблоном", async () => {
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO("", liveUrl, { nodes: [...liveView(), element("dialog")] }));
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") expect(result.reason).toBe("uncertain_outcome");
});
test("закрытый нативный шаблон не скрывает следующий открытый диалог", async () => {
  const header = element("header", {}, element("dialog"), element("dialog", { open: "" }));
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO("", liveUrl, { nodes: [...liveView(), header] }));
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") expect(result.reason).toBe("uncertain_outcome");
});
test("закрытый DOM шаблон не обходит нативный диалог инструмента", async () => {
  const header = element("header", {}, element("dialog"));
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO("", liveUrl, { toolDialog: true, nodes: [...liveView(), header] }));
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") expect(result.reason).toBe("uncertain_outcome");
});
for (const dialog of [
  '<div role="dialog" hidden></div>', '<dialog hidden></dialog>',
  '<header><dialog open></dialog></header>', '<header><dialog open="false"></dialog></header>',
  '<header><dialog role></dialog></header>', '<header><dialog role="dialog"></dialog></header>',
  '<header><dialog aria-modal></dialog></header>', '<header><dialog aria-modal="false"></dialog></header>',
  '<header><dialog><dialog open></dialog></dialog></header>',
  '<header><dialog></dialog><div role="dialog"></div></header>',
  '<header><dialog></dialog></header><dialog open></dialog>',
  '<header><dialog></header>', '<header><dialog/>', '<header></header><dialog></dialog>',
  '<header><dialog class="broken></dialog></header>', '<header><dialog',
  '<header><dialog></dialog></header invalid>', '<header><div><dialog></div></dialog></header>',
  '<header><div><dialog><header></dialog></header></div></header>',
  '<header><div><header></header><dialog></dialog></div></header>',
  '<header><div><dialog open><header></header></dialog></div></header>',
  '<header><div><dialog role="dialog"><header></header></dialog></div></header>',
]) test(`HTTP неопределённый или активный диалог останавливает чтение ${dialog}`, async () => {
  const result = await searchMarket(query, 1, http(dialog + zone()));
  expect(result.status).toBe("manual_check");
  expect(result.reasons).toEqual(["dialog"]);
});
for (const dialog of [
  '<header><dialog></dialog></header>',
  '<HEADER><DIALOG CLASS="template"></DIALOG></HEADER>',
  '<header class="head"><dialog class="template"><span>Выбор города</span></dialog></header>',
  '<header><dialog class="template" aria-labelledby="city-title"><h2 id="city-title">Выбор города</h2></dialog></header>',
  '<header data-zone-name="header"><div><dialog class="template" aria-labelledby="label"><header>Город</header><span id="label">Выбор города</span></dialog></div></header>',
]) test(`HTTP закрытый header шаблон сохраняет анонимную выдачу ${dialog}`, async () => {
  const result = await searchMarket(query, 1, { ...http(dialog + zone()), async readPage() { throw new Error("Распознанная HTTP-выдача не требует DOM"); } });
  expect(result.status).toBe("candidates");
  expect(result.offers[0]).toMatchObject({ url, offerId: "offer1", priceKopecks: 220000 });
});
test("закрытый HTTP header шаблон сохраняет первичные SSR productSnippet предложения", async () => {
  const body = '<header data-zone-name="header"><div><dialog class="template" aria-labelledby="label"><header>Город</header><span id="label">Выбор города</span></dialog></div></header>' + patch({
    productShowPlace: { p: { productId: "123", productSnippetId: "prime-offer1", urls: { direct: url } } },
    productSnippet: { "prime-offer1": { productPayload: { title: { value: "Кабель" }, cartButton: { price: { valueFmt: "2 200" } } }, baobabPayload: { wareId: "offer1", shopId: "shop1", marketSku: "sku1" } } },
    visibleSearchResult: { r: { hasNextPage: true } },
  });
  const result = await searchMarket(query, 1, { ...http(body), async readPage() { throw new Error("SSR не требует DOM"); } });
  expect(result.status).toBe("candidates");
  expect(result.hasNextPage).toBe(true);
  expect(result.offers[0]).toMatchObject({ url, offerId: "offer1", priceKopecks: 220000 });
});
for (const attributes of [
  'role="&#100;ialog"', 'role="&#x64;ialog"', 'role=&#100;ialog',
  'ROLE="DiAlOg"', 'role="button &#97;lertdialog"', 'role="\talertdialog\nbutton "',
  'role="&#100ialog"', 'role="&#x64ialog"', 'role="button&#32;dialog"',
  'role="button&Tab;dialog"', 'role="button&NewLine;alertdialog"',
  'role="&#1114112;dialog"', 'role="&#xD800;"', 'role="&#0;"',
  'role="&#9999999999999999999999999999999;"', 'role="&#x;dialog"',
  'role', 'role=""', 'role="dialog" role="button"', 'role="dialog',
]) test(`HTTP вторичный role диалог не скрывается за закрытым header шаблоном: ${attributes}`, async () => {
  const body = '<header><dialog class="template"></dialog></header><div hidden ' + attributes + '></div>' + zone();
  const result = await searchMarket(query, 1, { ...http(body), async readPage() { throw new Error("После HTTP-диалога DOM запрещён"); } });
  expect(result.status).toBe("manual_check");
  expect(result.reasons).toEqual(["dialog"]);
  expect(result.offers).toEqual([]);
});
for (const attributes of ['role="button"', 'role="button&#32;navigation"', 'role=BuTtOn']) test(`HTTP обычные роли не скрывают предложение: ${attributes}`, async () => {
  const result = await searchMarket(query, 1, http('<div ' + attributes + '></div>' + zone()));
  expect(result.status).toBe("candidates");
  expect(result.offers[0]?.offerId).toBe("offer1");
});
for (const [prefix, reason] of [['SmartCaptcha', 'captcha'], ['<form action="https://passport.yandex.ru/auth"></form>', 'login']] as const) test(`вложенный закрытый HTTP шаблон не обходит ${reason}`, async () => {
  const result = await searchMarket(query, 1, http(prefix + '<header><div><dialog class="template"><header>Город</header></dialog></div></header>' + zone()));
  expect(result.status).toBe("manual_check");
  expect(result.reasons).toEqual([reason]);
  expect(result.offers).toEqual([]);
});
for (const collections of ["", card(null)]) test(`обратный alias do-waremd5 в wareId сохраняет первичный оффер при постороннем SSR: ${collections !== ""}`, async () => {
  const arrival = `${origin}/card/cable/123?wareId=${liveWare}&nid=456`;
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO(collections, arrival, { requestedUrl: liveUrl, nodes: liveView() }));
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer).toMatchObject({ url: liveUrl, offerId: liveWare, sku: "sku1", sellerId: "shop1", priceKopecks: 230000 });
  expect(result.offer.evidence.every(entry => entry.url === liveUrl)).toBe(true);
});
for (const view of [{ payload: { wareId: "neighbor" } }, { duplicateProduct: true }]) test(`конфликт первичного якоря не заменяется подходящим старым SSR: ${JSON.stringify(view)}`, async () => {
  const arrival = `${origin}/card/cable/123?wareId=${liveWare}&nid=456`;
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO(card(1200, { wareId: liveWare }), arrival, { requestedUrl: liveUrl, nodes: liveView(view) }));
  expect(result.status).toBe("unrecognized");
});
test("старый формат с длинным wareId без живого якоря сохраняет свою цену", async () => {
  const legacyUrl = `${origin}/card/cable/123?wareId=${liveWare}`;
  const result = await readMarketCard({ source: "yandex_market", url: legacyUrl, city: "Москва" }, browserIO(card(1200, { wareId: liveWare }), legacyUrl));
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer).toMatchObject({ offerId: liveWare, priceKopecks: 120000 });
});
for (const arrival of [
  `${origin}/card/cable/123?wareId=${liveWare}`,
  `${origin}/card/cable/123?wareId=${liveWare}&nid=999`,
  `${origin}/card/cable/123?wareId=Zbcdefghijklmnopqr_-12&nid=456`,
]) test(`обратный alias не теряет параметры или идентичность ${arrival}`, async () => {
  const result = await readMarketCard({ source: "yandex_market", url: liveUrl, city: "Москва" }, browserIO("", arrival, { requestedUrl: liveUrl, nodes: liveView() }));
  expect(result.status).not.toBe("ok");
});
for (const script of [
  '<!DOCTYPE html><script>if(a<e.length&&n>0){};if(j<i.length&&m>1){}</script>',
  '<!-- <script><dialog open></dialog></script> --><script>if(a<e.length&&n>0){}</script>',
  '<script>const template = \'<dialog open></dialog><div role="dialog"></div>\';</script>',
  '<script>const template = \'<form action="https://passport.yandex.ru/auth"></form><iframe src="captcha"></iframe>\';</script>',
  '<script>const marker = "SmartCaptcha";</script>',
  '<script>const end = "</script-not-a-tag>";if(a<e.length&&n>0){}</ScRiPt >',
  '<script><!--<script>const template = "<dialog open></dialog>";</script>--></script>',
]) test(`HTTP raw text не создаёт элементы и сохраняет предложения: ${script}`, async () => {
  const header = '<header><div><dialog class="template"><header>Город</header></dialog></div></header>';
  for (const offers of [zone(), patch({
    productShowPlace: { p: { productId: "123", productSnippetId: "prime-offer1", urls: { direct: url } } },
    productSnippet: { "prime-offer1": { productPayload: { title: { value: "Кабель" }, cartButton: { price: { valueFmt: "2 200" } } }, baobabPayload: { wareId: "offer1", shopId: "shop1", marketSku: "sku1" } } },
  })]) {
    const result = await searchMarket(query, 1, { ...http(script + header + offers), async readPage() { throw new Error("HTTP-предложения не требуют DOM"); } });
    expect(result.status).toBe("candidates");
    expect(result.offers[0]).toMatchObject({ url, offerId: "offer1", priceKopecks: 220000 });
  }
});
for (const [suffix, reason] of [
  ['<dialog open></dialog>', 'dialog'],
  ['<div role="&#100;ialog"></div>', 'dialog'],
  ['<form action="https://passport.yandex.ru/auth"></form>', 'login'],
  ['<iframe src="captcha"></iframe>', 'captcha'],
] as const) test(`реальный ${reason} сразу после script сохраняет остановку`, async () => {
  for (const script of ['<script>if(a<e.length&&n>0){}</script>', '<script>const end = "</script>', '<script><!--<script>ignored</script>--></script>']) {
    const result = await searchMarket(query, 1, { ...http(script + suffix + zone()), async readPage() { throw new Error("После HTTP-остановки DOM запрещён"); } });
    expect(result.status).toBe("manual_check");
    expect(result.reasons).toEqual([reason]);
    expect(result.offers).toEqual([]);
  }
});
for (const marker of ['<!-->', '<!--->']) test(`перекрывающийся script маркер ${marker} не скрывает настоящий диалог`, async () => {
  for (const prefix of ['', '<!--text', '<!--<script>']) {
    for (const dialog of ['<dialog open></dialog>', '<div role="&#100;ialog"></div>']) {
      const body = '<script>' + prefix + marker + '<script></script>' + dialog + '</script>' + zone();
      const result = await searchMarket(query, 1, { ...http(body), async readPage() { throw new Error("После HTTP-диалога DOM запрещён"); } });
      expect(result.status).toBe("manual_check");
      expect(result.reasons).toEqual(["dialog"]);
      expect(result.offers).toEqual([]);
    }
  }
});
for (const prefix of ['<!-->', '<!--->', '<!-- --!>', '<!unknown <script>>', '<?unknown <script>>']) test(`необычная граница комментария не скрывает настоящий диалог: ${prefix}`, async () => {
  const result = await searchMarket(query, 1, http(prefix + '<div role="&#100;ialog"></div><!-- --></script>' + zone()));
  expect(result.status).toBe("manual_check");
  expect(result.offers).toEqual([]);
});
test("script в quoted attribute не скрывает настоящий role после элемента", async () => {
  const result = await searchMarket(query, 1, http('<div title="<script>"></div><div role="&#100;ialog"></div></script>' + zone()));
  expect(result.status).toBe("manual_check");
  expect(result.reasons).toEqual(["dialog"]);
});
for (const script of ['<script/>', '<script src="test"/>', '<script title="broken>', '<script>unterminated']) test(`неопределённый script не разрешает выдачу: ${script}`, async () => {
  const result = await searchMarket(query, 1, http(script + '<div role="&#100;ialog"></div>' + zone()));
  expect(result.status).toBe("manual_check");
  expect(result.offers).toEqual([]);
});
test("поддельная ссылка внутри script не связывается с соседним snippet", async () => {
  const body = zone().replace(/<a[\s\S]*?<\/a>/, `<script>const link = '<a href="${url}">';</script>`);
  const result = await searchMarket(query, 1, http(body));
  expect(result.offers).toEqual([]);
});
test("поддельный noframes внутри script не создаёт SSR предложение", async () => {
  const result = await searchMarket(query, 1, http('<script>const patch = ' + JSON.stringify(patch({ visibleSearchResult: { main: { total: 0 } } })) + '</script>' + zone()));
  expect(result.status).toBe("candidates");
  expect(result.offers[0]?.offerId).toBe("offer1");
});
test("опасные прямые ссылки не доходят до транспорта", async () => {
  const io: ShoppingIO = { ...http(""), async readPage() { throw new Error("Недопустимый URL дошёл до браузера"); } };
  const result = await readMarketCard({ source: "yandex_market", url: `${url}&token=secret`, city: "Москва" }, io);
  expect(result.status).toBe("blocked");
});
