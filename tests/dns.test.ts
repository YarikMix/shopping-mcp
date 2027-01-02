import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { readPage } from "../src/browser.ts";
import { readAddress } from "../src/http.ts";
import { verify } from "../src/verify.ts";
import type { PageData, PageRead, Query, ShoppingIO, Tool } from "../src/types.ts";

const origin = "https://www.dns-shop.ru";
const id = "12345678abcdd582";
const guid = "12345678-abcd-1234-9876-0000000d5820";
const url = `${origin}/product/${id}/`;
const ref = { source: "dns" as const, url, city: "Москва", productId: id, guid, sku: "1234567", cityId: "11111111-2222-3333-4444-555555555555" };
const query = { text: "кабель", city: "Москва", requirements: [] };

// Небольшое дерево поддерживает используемое подмножество CSS без стороннего DOM
class Node {
  parentElement: Node | null = null;
  // Пустое значение означает отсутствие CSS-переопределения
  computedStyle = { display: "", visibility: "", opacity: "1", pointerEvents: "auto", contentVisibility: "visible" };
  rects = [{ width: 120, height: 32 }];
  getClientRects() { return this.rects; }
  constructor(readonly tag: string, readonly attrs: Record<string, string> = {}, readonly text = "", readonly children: Node[] = []) {
    for (const child of children) child.parentElement = this;
  }
  get textContent(): string { return this.text + this.children.map(n => n.textContent).join(" "); }
  get nodeType() { return 1; }
  get childNodes(): unknown[] { return [{ nodeType: 3, textContent: this.text }, ...this.children]; }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  matches(selector: string): boolean {
    return selector.split(",").some(part => {
      const s = part.trim();
      const descendant = s.match(/^(.*)\s+([^\s]+)$/);
      if (descendant) {
        if (!this.matches(descendant[2])) return false;
        for (let node = this.parentElement; node; node = node.parentElement) if (node.matches(descendant[1])) return true;
        return false;
      }
      if (s === ":disabled") return this.tag === "button" && (this.attrs.disabled !== undefined || this.closest('fieldset[disabled]') !== null);
      const tag = s.match(/^[a-z][\w-]*/i)?.[0];
      if (tag && tag !== this.tag) return false;
      for (const match of s.matchAll(/\.([\w-]+)/g)) if (!(this.attrs.class ?? "").split(" ").includes(match[1])) return false;
      for (const match of s.matchAll(/\[([\w-]+)(?:([*^]?=)"([^"]*)")?\]/g)) {
        const value = this.attrs[match[1]];
        if (value === undefined) return false;
        if (match[2] === "=" && value !== match[3]) return false;
        if (match[2] === "*=" && !value.includes(match[3])) return false;
        if (match[2] === "^=" && !value.startsWith(match[3])) return false;
      }
      return true;
    });
  }
  closest(selector: string): Node | null { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  querySelectorAll(selector: string): Node[] {
    const result: Node[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) result.push(child);
      result.push(...child.querySelectorAll(selector));
    }
    return result;
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}
const n = (tag: string, attrs: Record<string, string> = {}, text = "", children: Node[] = []) => new Node(tag, attrs, text, children);
function computedStyleOf(node: Node) {
  let visibility = "visible";
  for (let ancestor: Node | null = node; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor.computedStyle.visibility) { visibility = ancestor.computedStyle.visibility; break; }
  }
  return { ...node.computedStyle, display: node.computedStyle.display || (node.attrs.hidden !== undefined ? "none" : "block"), visibility };
}
function documentOf(children: Node[], city = "Москва") {
  return n("document", {}, "", [n("span", { "data-city-name": city, "data-city-id": "11111111-2222-3333-4444-555555555555" }), ...children]);
}
function tile(product = id) {
  return n("div", { class: "catalog-product", "data-product": guid, "data-code": "1234567" }, "", [
    n("a", { class: "catalog-product__name", href: `/product/${product}/` }, "Кабель Example C20"),
    n("div", { class: "product-buy__price" }, "1 299 ₽", [n("span", { class: "product-buy__prev" }, "1 999"), n("span", { class: "product-buy__sub" }, "от 120 ₽/мес")]),
  ]);
}
function listing(children = [tile()]) { return n("div", { class: "catalog-products" }, "", children); }
function card(extra: Node[] = [], price = "1 299 ₽") {
  return n("div", { "data-product-card": guid, class: "product-card-top" }, "", [
    n("h1", { class: "product-card-top__title" }, "Кабель Example C20"),
    n("div", { class: "product-card-top__code" }, "Код товара: 1234567"),
    n("div", { class: "product-buy__price" }, price),
    n("div", { class: "available" }, "Под заказ к пятнице"),
    n("button", { class: "buy-btn" }, "Купить"), ...extra,
  ]);
}
function stock(wrapped: number | null = null, max = 1, display = 1) {
  const branch: Record<string, unknown> = { branchId: "store-a", maxCount: max, when: "2027-01-08" };
  if (wrapped !== null) branch.maxCountWithWrapped = wrapped;
  return n("script", { type: "application/json" }, JSON.stringify({ productId: guid, cityId: "11111111-2222-3333-4444-555555555555", shops: [
    { id: "store-a", title: "Магазин A", cityId: "11111111-2222-3333-4444-555555555555", showcases: [{ productId: guid, count: display }] },
  ], avail: { products: [{ productId: guid, branches: [branch] }] }, data: { groups: [{ points: [{ label: "Неделя 1", priceNum: 999 }] }] } }));
}
async function adapter() {
  expect(await Bun.file(new URL("../src/sources/dns.ts", import.meta.url)).exists(), "Нужен загружаемый DNS адаптер").toBe(true);
  return import("../src/sources/dns.ts");
}
function ioFor(doc: Node, options: { origin?: string; arrivedUrl?: string; drift?: boolean; transport?: boolean; network?: (url: string, init: RequestInit) => Promise<Response>; config?: Record<string, unknown> } = {}) {
  const requests: PageRead[] = [];
  const io: ShoppingIO = {
    async readPublic() { throw new Error("DNS не использует HTTP"); },
    async resumePage() { throw new Error("Не запрашивалось"); },
    async readPage<T extends PageData>(request: PageRead<T>) {
      requests.push(request);
      expect(readAddress(request)?.href).toBe(request.url);
      const location = { origin: options.origin ?? origin, href: options.arrivedUrl ?? request.url };
      const document = {
        querySelector: (s: string) => doc.querySelector(s),
        querySelectorAll: (s: string) => { const result = doc.querySelectorAll(s); if (options.drift) location.origin = "https://example.org"; return result; },
      };
      const payload = await runInNewContext(`(${request.extractor})()`, {
        document, location, URL, FormData, TextDecoder, AbortController, setTimeout, clearTimeout,
        getComputedStyle: computedStyleOf,
        window: { baseHeaderConfig: { config: options.config ?? { cityGuid: "11111111-2222-3333-4444-555555555555", siteId: "8c2e120b-8732-48a7-8178-0e04d47962d8" } } },
        fetch: options.network ?? (async () => new Response("", { status: 403 })),
      });
      if (options.transport) {
        const names = ["get_server_version", "list_pages", "take_snapshot", "evaluate_script"];
        const tool: Tool = {};
        for (const name of names) tool[`mcp__chrome_devtools_${name}`] = async () => {
          const data: Record<string, unknown> = { agentBrowser: { generation: "g", structured: true, tools: names.map(n => `mcp__chrome_devtools_${n}`) } };
          if (name === "get_server_version") Object.assign(data, { upstreamVersion: "1.2.3", sourceCommit: "a".repeat(40), pluginVersion: `1.2.3-y.${"a".repeat(7)}`, buildKind: "release" });
          if (name === "list_pages") data.pages = [{ id: 1, targetId: "t", url: request.url, ownership: { state: "self" } }];
          if (name === "take_snapshot") data.snapshot = { role: "RootWebArea", id: "doc", url: request.url };
          return { details: { structuredContent: data, rawContent: name === "evaluate_script" ? `Script ran on page and returned:\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\`` : "" } };
        };
        return readPage(tool, { ...request, identity: { targetId: "t", pageId: 1, browserGeneration: "g", origin } });
      }
      const identity = { targetId: "t", pageId: 1, browserGeneration: "g", origin };
      if (payload.origin !== origin) return { status: "stopped", reason: "origin_changed", evidence: [] };
      if (["captcha", "login"].includes(payload.status)) return { status: "paused", paused: { identity, request, reason: payload.status, checkedAt: "2027-01-01T00:00:00Z", evidence: [] } };
      if (payload.status === "dialog") return { status: "stopped", reason: "uncertain_outcome", evidence: [] };
      return { status: "ok", data: request.decode(payload.data), identity, checkedAt: "2027-01-01T00:00:00Z" };
    },
  };
  return { io, requests };
}

function liveDocument(children: Node[]) {
  return n("document", {}, "", [
    n("div", { class: "header-top-menu__city-selector" }, "", [n("span", { class: "city-select__text_ab12" }, "Москва")]),
    n("div", { class: "address" }, "Казань, улица Примерная"), ...children,
  ]);
}
function productRecord(overrides: Record<string, unknown> = {}) {
  return { "@context": "https://schema.org", "@type": "Product", name: "Кабель Example C20", sku: "1234567",
    brand: { "@type": "Brand", name: "Example" },
    offers: { "@type": "Offer", url, availability: "https://schema.org/InStock", price: "1299", priceCurrency: "RUB" }, ...overrides };
}
function liveCard(records: unknown[] = [productRecord()], code?: string, availability = "В наличии") {
  return n("div", { class: "product-card", "data-product-card": guid }, "", [
    n("h1", { class: "product-card-top__title" }, "Кабель Example C20"),
    ...(code ? [n("div", { class: "product-card-top__code" }, `Код товара: ${code}`)] : []),
    n("div", { class: "product-card-top__buy" }, "", [n("div", { class: "product-buy__price" }, "1 299 ₽"), n("button", { class: "buy-btn" }, "Купить")]),
    n("div", { class: "product-card-top__avails" }, "", [n("div", { class: "order-avail-wrap_main" }, availability)]),
    ...records.map(record => n("script", { type: "application/ld+json" }, JSON.stringify(record))),
  ]);
}

for (const scenario of ["exact", "wrong_model", "wide"] as const) test(`точный DNS-переход связывает полный поиск и проверяет исходную модель: ${scenario}`, async () => {
  const { searchDns } = await adapter();
  const arrivedUrl = `${origin}/product/${id}/cable-acme-c20/`;
  const model = scenario === "wrong_model" ? "C25" : "C20";
  const doc = documentOf([n("div", { "data-product-card": guid }, "", [
    n("h1", { class: "product-card-top__title" }, `cable Acme ${model}`),
    n("div", { class: "product-card-top__code" }, "Код товара: 1234567"),
    n("div", { class: "product-buy__price" }, "1 000 ₽"),
    n("div", { class: "available" }, "В наличии"),
    n("button", { class: "buy-btn" }, "Купить"),
    ...[["Модель", model], ["Производитель", "Acme"]].map(([field, value]) => n("div", { class: "product-characteristics__spec" }, "", [n("span", { class: "product-characteristics__spec-title" }, field), n("span", { class: "product-characteristics__spec-value" }, value)])),
  ])]);
  const q: Query = { text: scenario === "wide" ? "cable" : "cable Acme C20", city: "Москва", requirements: [], selection: { kind: "product", models: ["Acme C20"] }, alternatives: { kind: "coded", brand: "Acme", category: "cable", exactText: "cable Acme C20", widerText: "cable", allowPack: false, allowBrand: true, replacementModel: "Example D20" } };
  const { io, requests } = ioFor(doc, { arrivedUrl });
  const result = await searchDns(q, 1, { ...io, async readPage(request) {
    const read = await io.readPage(request);
    return read.status === "ok" ? { ...read, url: arrivedUrl } : read;
  } });
  expect(requests[0]?.url).toBe(scenario === "wide" ? "https://www.dns-shop.ru/search/?q=cable&p=1" : "https://www.dns-shop.ru/search/?q=cable+Acme+C20&p=1");
  expect(requests[0]?.exactModel).toBe(scenario === "wide" ? undefined : "cable Acme C20");
  if (scenario === "exact") {
    expect(result.status).toBe("candidates");
    expect(result.openedCard).toMatchObject({ url: arrivedUrl, manufacturer: "Acme", model: "C20", sku: "1234567" });
  } else {
    expect(result.status).toBe("unrecognized");
    expect(result.reasons).toContain("identity_mismatch");
    expect(result.openedCard).toBeUndefined();
  }
});

for (const scenario of ["exact", "flavor", "variant", "wide", "wrong_arrival"] as const) test(`описательный DNS-переход проверяет свойства, а не порядок слов: ${scenario}`, async () => {
  const { searchDns } = await adapter();
  const arrivedUrl = `${origin}/product/${id}/syrup-barline-vanilla-375-ml/`;
  const title = scenario === "flavor" ? "Barline Syrup Vanilla Cinnamon 375 ml" : "Barline Syrup Vanilla 375 ml";
  const doc = documentOf([n("div", { "data-product-card": guid }, "", [
    n("h1", { class: "product-card-top__title" }, title),
    n("div", { class: "product-card-top__code" }, "Код товара: 1234567"),
    ...(scenario === "variant" ? [n("div", { class: "product-characteristics__spec" }, "", [n("span", { class: "product-characteristics__spec-title" }, "Вариант"), n("span", { class: "product-characteristics__spec-value" }, "1 l")])] : []),
  ])]);
  const q: Query = { text: scenario === "wide" ? "syrup Vanilla" : "syrup Barline Vanilla 375 ml", city: "Москва", requirements: [{ field: "flavor", value: "Vanilla" }, { field: "volume", value: "375 ml" }], selection: { kind: "product", models: ["Barline Vanilla"] }, alternatives: { kind: "descriptive", brand: "Barline", category: "syrup", exactText: "syrup Barline Vanilla 375 ml", widerText: "syrup Vanilla", pack: { field: "volume", value: 375, unit: "ml" }, allowPack: true, allowBrand: true } };
  const { io, requests } = ioFor(doc, { arrivedUrl });
  const result = await searchDns(q, 1, { ...io, async readPage(request) {
    const read = await io.readPage(request);
    return read.status === "ok" ? { ...read, url: scenario === "wrong_arrival" ? `${origin}/product/aaaaaaaaaaaaaaaa/` : arrivedUrl } : read;
  } });
  expect(requests[0]?.exactModel).toBe(scenario === "wide" ? undefined : "syrup Barline Vanilla 375 ml");
  expect(result.status).toBe(scenario === "exact" ? "candidates" : "unrecognized");
  if (scenario === "exact") expect(result.openedCard).toMatchObject({ title, sku: "1234567", url: arrivedUrl });
  else expect(result.openedCard).toBeUndefined();
});
test("реальная пустая DNS выдача исключает 24 основные посторонние плитки", async () => {
  const { searchDns } = await adapter();
  const doc = liveDocument([n("h1", { class: "title" }, "По вашему запросу ничего не найдено"), listing(Array.from({ length: 24 }, () => tile()))]);
  const result = await searchDns(query, 1, ioFor(doc).io);
  expect(result.status).toBe("empty");
  expect(result.offers).toEqual([]);
});
for (const markers of [
  [n("h1", { class: "title" }, "Результаты поиска"), n("h2", { "data-role": "items-count" }, "Ничего не найдено")],
  [n("h2", { "data-role": "items-count" }, "Результаты поиска"), n("h1", { class: "title" }, "По вашему запросу ничего не найдено")],
  [n("span", { "data-role": "items-filtered-count" }, "24"), n("span", { "data-role": "items-filtered-count" }, "0")],
]) test(`каждый основной маркер пустоты учитывается после ${markers[0].text}`, async () => {
  const { searchDns } = await adapter();
  const doc = liveDocument([...markers, listing(Array.from({ length: 24 }, () => tile()))]);
  const result = await searchDns(query, 1, ioFor(doc).io);
  expect(result.status).toBe("empty");
  expect(result.offers).toEqual([]);
});

for (const arrivedUrl of [`${origin}/search/?q=кабель&p=1`, `${origin}/catalog/17a8a01d16404e77/kabeli/?q=кабель`]) test(`поверхность поиска ${new URL(arrivedUrl).pathname} сохраняет город заголовка`, async () => {
  const { searchDns } = await adapter();
  const result = await searchDns(query, 1, ioFor(liveDocument([listing(), liveCard()]), { arrivedUrl }).io);
  expect(result.status).toBe("candidates");
  expect(result.offers[0]).toMatchObject({ url, sku: "1234567", city: "Москва", priceKopecks: 129900 });
});

for (const price of ["1299", 1299]) test(`основная живая карточка связывает SKU JSON-LD, цену ${price} и наличие`, async () => {
  const { readDnsCard } = await adapter();
  const record = productRecord({ offers: { ...productRecord().offers, price } });
  const result = await readDnsCard({ ...ref, cityId: undefined }, ioFor(liveDocument([liveCard([record])])).io);
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer).toMatchObject({ sku: "1234567", manufacturer: "Example", priceKopecks: 129900, city: "Москва", inStock: true, orderable: true, sellerId: null, feeKopecks: null });
  expect(result.offer.evidence.some(item => item.field === "inStock" && item.value === "true")).toBe(true);
});
for (const conflictingOffer of [false, true]) test(`Product в head с текущим url и конфликтом offers.url ${conflictingOffer}`, async () => {
  const { readDnsCard } = await adapter();
  const record = productRecord({ url });
  if (conflictingOffer) record.offers.url = `${origin}/product/aaaaaaaaaaaaaaaa/`;
  const doc = liveDocument([
    n("head", {}, "", [n("script", { type: "application/ld+json" }, JSON.stringify(record))]),
    liveCard([], "1234567"),
  ]);
  const result = await readDnsCard({ ...ref, cityId: undefined }, ioFor(doc).io);
  expect(result.status).toBe(conflictingOffer ? "unrecognized" : "ok");
});

for (const malformed of [{ name: {} }, { brand: { name: {} } }]) test(`некорректный Product ${Object.keys(malformed)[0]} не прерывает адаптер`, async () => {
  const { readDnsCard } = await adapter();
  const result = await readDnsCard({ ...ref, cityId: undefined }, ioFor(liveDocument([liveCard([productRecord(malformed)], "1234567")])).io);
  expect(result.status).toBe("unrecognized");
});
for (const conflict of ["sku", "name", "url", "price", "currency", "availability", "duplicate"] as const) test(`живая карточка не принимает конфликт Product ${conflict}`, async () => {
  const { readDnsCard } = await adapter();
  const record = productRecord();
  if (conflict === "sku") record.sku = "7654321";
  if (conflict === "name") record.name = "Соседний товар";
  if (conflict === "url") record.offers.url = `${origin}/product/aaaaaaaaaaaaaaaa/`;
  if (conflict === "price") record.offers.price = "99";
  if (conflict === "currency") record.offers.priceCurrency = "USD";
  if (conflict === "availability") record.offers.availability = "https://schema.org/OutOfStock";
  const result = await readDnsCard({ ...ref, cityId: undefined }, ioFor(liveDocument([liveCard(conflict === "duplicate" ? [record, record] : [record], "1234567")])).io);
  expect(result.status).toBe("unrecognized");
});
test("кнопка покупки без явного наличия не создаёт складской остаток", async () => {
  const { readDnsCard } = await adapter();
  const record = productRecord();
  delete (record.offers as Partial<typeof record.offers>).availability;
  const result = await readDnsCard({ ...ref, cityId: undefined }, ioFor(liveDocument([liveCard([record], undefined, "Уточняйте в магазине")])).io);
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.offer).toMatchObject({ orderable: true, inStock: null, sellerId: null, feeKopecks: null });
});
for (const [tag, attrs, reason] of [
  ["div", { id: "qrator-challenge" }, "captcha"], ["form", { action: "/login/" }, "login"], ["dialog", { open: "" }, "dialog"],
] as const) test(`живая карточка сохраняет остановку ${reason}`, async () => {
  const { readDnsCard } = await adapter();
  const result = await readDnsCard({ ...ref, cityId: undefined }, ioFor(liveDocument([liveCard(), n(tag, attrs)])).io);
  expect(result.status).toBe(reason === "dialog" ? "stopped" : "paused");
});
test("dns_details без кода не заимствует SKU из JSON-LD и не делает POST", async () => {
  const { readDnsDetails } = await adapter();
  let calls = 0;
  const result = await readDnsDetails({ ...ref, cityId: undefined }, ioFor(liveDocument([liveCard()]), { network: async () => { calls++; return Response.json({}); } }).io);
  expect(result.status).toBe("unrecognized");
  expect(calls).toBe(0);
});

const cableQuery = { ...query, variantRequirements: {
  lengthMm: { min: 200, max: 250 }, speedGbps: 40, usb4: true,
  connectors: ["usb_c_male", "usb_c_male"] as ["usb_c_male", "usb_c_male"],
} };
function cableCard(control: "enabled" | "disabled" | "aria-disabled" | "missing" = "enabled") {
  const specs = [
    ["Длина кабеля", "0.2 м"], ["Скорость передачи данных", "40 Гбит/с"], ["Версия USB", "USB 4.0"],
    ["Разъем 1", "USB Type-C штекер"], ["Разъем 2", "USB Type-C штекер"],
    ["Артикул производителя", "C20"], ["Модель", "C20"], ["Производитель", "Example"], ["Вариант", "20 см"],
  ].map(([field, value]) => n("div", { class: "product-characteristics__spec" }, "", [
    n("div", { class: "product-characteristics__spec-title" }, field),
    n("div", { class: "product-characteristics__spec-value" }, value),
  ]));
  const root = card(specs);
  const children = root.children.filter(node => !node.matches('.available, .buy-btn'));
  children.push(n("div", { class: "available" }, "В наличии"));
  children.push(n("aside", { class: "recommendations" }, "", [n("button", { class: "buy-btn" }, "Купить")]));
  if (control !== "missing") children.push(n("button", {
    class: "buy-btn", ...(control === "disabled" ? { disabled: "" } : {}),
    ...(control === "aria-disabled" ? { "aria-disabled": "true" } : {}),
  }, "Купить"));
  return n("div", root.attrs, "", children);
}

test("наличие и основная кнопка покупки подтверждают технический вариант без сертификата", async () => {
  const { readDnsCard } = await adapter();
  const result = await readDnsCard(ref, ioFor(documentOf([cableCard()]), { transport: true }).io);
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  const checked = verify(cableQuery, result.offer, result.offer, null);
  expect(checked.status).toBe("confirmed");
  expect(checked.reasons).toEqual([]);
  expect(checked.offer.variantDetails).toMatchObject({ lengthMm: 200, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"] });
  expect(result.offer.article).toBe("C20");
  expect(result.offer.variant).toBe("20 см");
  expect(result.offer.sellerId).toBeNull();
  expect(result.offer.feeKopecks).toBeNull();
  for (const field of ["Длина кабеля", "Скорость передачи данных", "Версия USB", "Разъем 1", "Разъем 2", "inStock", "orderable"]) {
    expect(result.offer.evidence.some(item => item.field === field && item.url === url && !!item.checkedAt)).toBe(true);
  }
});
for (const control of ["disabled", "aria-disabled", "missing"] as const) test(`рекомендация не подтверждает заказ при основной кнопке ${control}`, async () => {
  const { readDnsCard } = await adapter();
  const result = await readDnsCard(ref, ioFor(documentOf([cableCard(control)]), { transport: true }).io);
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer.orderable).toBe(control === "missing" ? null : false);
  expect(verify(cableQuery, result.offer, result.offer, null).status).not.toBe("confirmed");
});
for (const state of ["fieldset", "aria-ancestor", "inert", "display", "visibility", "opacity", "pointer-events", "content-visibility", "no-box", "unrelated"] as const) test(`неактивный основной контроль ${state} не подтверждает заказ`, async () => {
  const { readDnsCard } = await adapter();
  const root = cableCard();
  const index = root.children.findIndex(node => node.matches('button.buy-btn'));
  const button = root.children[index];
  const wrapper = n(state === "fieldset" ? "fieldset" : "div", state === "fieldset" ? { disabled: "" } : state === "aria-ancestor" ? { "aria-disabled": "true" } : state === "inert" ? { inert: "" } : {}, "", [button]);
  wrapper.parentElement = root;
  root.children[index] = wrapper;
  if (state === "display") wrapper.computedStyle.display = "none";
  if (state === "visibility") wrapper.computedStyle.visibility = "hidden";
  if (state === "opacity") wrapper.computedStyle.opacity = "0";
  if (state === "pointer-events") wrapper.computedStyle.pointerEvents = "none";
  if (state === "content-visibility") wrapper.computedStyle.contentVisibility = "hidden";
  if (state === "no-box") button.rects = [];
  if (state === "unrelated") button.attrs.class = "compare-btn";
  const result = await readDnsCard(ref, ioFor(documentOf([root]), { transport: true }).io);
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.offer.orderable).not.toBe(true);
  expect(verify(cableQuery, result.offer, result.offer, null).status).not.toBe("confirmed");
});

test("неизвестный продавец не подтверждает переданную идентичность продавца", async () => {
  const { readDnsCard } = await adapter();
  const result = await readDnsCard({ ...ref, sellerId: "another-seller" }, ioFor(documentOf([cableCard()]), { transport: true }).io);
  expect(result).toEqual({ status: "unrecognized", reason: "identity_mismatch" });
});
test("несовпадающий разъем и чужой город не подтверждаются технической карточкой", async () => {
  const { readDnsCard } = await adapter();
  for (const city of ["Москва", "Казань"]) {
    const root = cableCard();
    if (city === "Москва") {
      const row = root.children.find(node => node.children[0]?.text === "Разъем 2")!;
      row.children[1] = n("div", { class: "product-characteristics__spec-value" }, "USB Type-C гнездо");
    }
    const result = await readDnsCard(ref, ioFor(documentOf([root], city), { transport: true }).io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(verify(cableQuery, result.offer, result.offer, null).status).toBe("rejected");
  }
});

test("emptyWith24Recommendations: основная пустота важнее соседних плиток", async () => {
  const { searchDns } = await adapter();
  const doc = documentOf([n("h1", { "data-role": "items-count" }, "Ничего не найдено"), n("aside", { class: "recommendations" }, "", Array.from({ length: 24 }, () => tile()))]);
  const result = await searchDns(query, 1, ioFor(doc).io);
  expect(result.status).toBe("empty"); expect(result.offers).toEqual([]);
});
for (const marker of [
  { role: "items-filtered-count", text: "0" },
  { role: "items-count", text: "Ничего не найдено" },
]) test(`основная выдача не пуста из-за ${marker.role} рекомендаций`, async () => {
  const { searchDns } = await adapter();
  const doc = documentOf([n("aside", { class: "recommendations" }, "", [n("h2", { "data-role": marker.role }, marker.text)]), listing()]);
  const result = await searchDns(query, 1, ioFor(doc, { transport: true }).io);
  expect(result.status).toBe("candidates");
  expect(result.offers.map(offer => offer.url)).toEqual([url]);
});

test("challengeBeforeEmpty: капча приостанавливает даже пустую выдачу", async () => {
  const { searchDns } = await adapter();
  const result = await searchDns(query, 1, ioFor(documentOf([n("div", { id: "qrator-challenge" }), n("h1", { "data-role": "items-count" }, "Ничего не найдено")])).io);
  expect(result.paused?.reason).toBe("captcha");
});
for (const passive of ["script", "template", "hidden", "display", "visibility", "opacity", "no-box"] as const) test(`пассивная защита ${passive} не блокирует DNS поиск, карточку и детали`, async () => {
  const { searchDns, readDnsCard, readDnsDetails } = await adapter();
  const marker = n("div", { class: "captcha" });
  const wrapper = n(passive === "template" ? "template" : "div", passive === "hidden" ? { hidden: "" } : {}, "", [marker]);
  if (passive === "display") wrapper.computedStyle.display = "none";
  if (passive === "visibility") wrapper.computedStyle.visibility = "hidden";
  if (passive === "opacity") wrapper.computedStyle.opacity = "0";
  if (passive === "no-box") marker.rects = [];
  const protection = passive === "script" ? n("script", { src: "/qrator.js" }) : wrapper;
  const empty = await searchDns(query, 1, ioFor(documentOf([protection, n("h1", { class: "title" }, "Ничего не найдено"), n("aside", {}, "", [listing()])]), { transport: true }).io);
  expect(empty.status).toBe("empty");
  expect(empty.offers).toEqual([]);
  expect((await searchDns(query, 1, ioFor(documentOf([protection, listing()]), { transport: true }).io)).status).toBe("candidates");
  expect((await readDnsCard(ref, ioFor(documentOf([protection, card()]), { transport: true }).io)).status).toBe("ok");
  expect((await readDnsDetails(ref, ioFor(documentOf([protection, card([stock()])]), { transport: true }).io)).status).toBe("ok");
});
for (const kind of ["qrator", "iframe", "control", "id", "aria", "boxless", "unknown"] as const) test(`видимая или неопределённая капча ${kind} приоритетна во всех DNS вызовах`, async () => {
  const { searchDns, readDnsCard, readDnsDetails } = await adapter();
  const hidden = n("div", { class: "captcha", hidden: "" });
  let marker = n("div", { id: "qrator-challenge" });
  if (kind === "iframe") marker = n("iframe", { src: "https://example.invalid/captcha" });
  if (kind === "control") marker = n("input", { name: "captcha" });
  if (kind === "id") marker = n("div", { id: "captcha" });
  if (kind === "aria") marker.attrs["aria-hidden"] = "true";
  if (kind === "boxless") { marker = n("div", { class: "captcha" }, "", [n("button", {}, "Проверить")]); marker.rects = []; marker.computedStyle.display = "contents"; }
  if (kind === "unknown") marker.getClientRects = () => { throw new Error("Нет данных о видимости"); };
  const search = await searchDns(query, 1, ioFor(documentOf([hidden, marker, n("h1", { class: "title" }, "Ничего не найдено"), listing()]), { transport: true }).io);
  expect(search.paused?.reason).toBe("captcha");
  const result = await readDnsCard(ref, ioFor(documentOf([hidden, marker, cableCard()]), { transport: true }).io);
  expect(result.status).toBe("paused");
  let calls = 0;
  const details = await readDnsDetails(ref, ioFor(documentOf([hidden, marker, card()]), { transport: true, network: async () => { calls++; return Response.json({}); } }).io);
  expect(details.status).toBe("paused");
  expect(calls).toBe(0);
});
for (const override of ["ancestor-visibility", "marker-visibility", "ancestor-hidden", "marker-hidden"] as const) test(`CSS-переопределение ${override} не скрывает видимую капчу от DNS`, async () => {
  const { searchDns, readDnsCard, readDnsDetails } = await adapter();
  const button = n("button", {}, "Проверить");
  const marker = n("div", { id: "captcha" }, "", [button]);
  const wrapper = n("div", {}, "", [marker]);
  if (override === "ancestor-visibility") {
    wrapper.computedStyle.visibility = "hidden";
    marker.computedStyle.visibility = "visible";
  }
  if (override === "marker-visibility") {
    marker.computedStyle.visibility = "hidden";
    button.computedStyle.visibility = "visible";
  }
  if (override === "ancestor-hidden") { wrapper.attrs.hidden = ""; wrapper.computedStyle.display = "block"; }
  if (override === "marker-hidden") { marker.attrs.hidden = ""; marker.computedStyle.display = "block"; }
  const search = await searchDns(query, 1, ioFor(documentOf([wrapper, n("h1", { class: "title" }, "Ничего не найдено"), listing()]), { transport: true }).io);
  expect(search.paused?.reason).toBe("captcha");
  expect((await readDnsCard(ref, ioFor(documentOf([wrapper, cableCard()]), { transport: true }).io)).status).toBe("paused");
  let calls = 0;
  const details = await readDnsDetails(ref, ioFor(documentOf([wrapper, card()]), { transport: true, network: async () => { calls++; return Response.json({}); } }).io);
  expect(details.status).toBe("paused");
  expect(calls).toBe(0);
});
test("один Qrator script без товаров остаётся неизвестной страницей во всех DNS вызовах", async () => {
  const { searchDns, readDnsCard, readDnsDetails } = await adapter();
  const { io } = ioFor(documentOf([n("script", { src: "/qrator.js" })]), { transport: true });
  expect((await searchDns(query, 1, io)).status).toBe("unrecognized");
  expect((await readDnsCard(ref, io)).status).toBe("unrecognized");
  expect((await readDnsDetails(ref, io)).status).toBe("unrecognized");
});
for (const phase of ["response", "body"] as const) test(`капча во время ${phase} прерывает детали без второго POST`, async () => {
  const { readDnsDetails } = await adapter();
  const doc = documentOf([n("script", { src: "/qrator.js" }), card()]);
  let calls = 0;
  const show = () => { const marker = n("div", { id: "captcha" }); marker.parentElement = doc; doc.children.push(marker); };
  const result = await readDnsDetails(ref, ioFor(doc, { transport: true, network: async () => {
    calls++;
    if (phase === "response") show();
    return new Response(new ReadableStream({ pull(controller) {
      if (phase === "body") show();
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ shops: [], avail: { products: [{ productId: guid, branches: [] }] } })));
      controller.close();
    } }, { highWaterMark: 0 }));
  } }).io);
  expect(result.status).toBe("paused");
  expect(calls).toBe(1);
});
test("unknownLayout: отсутствие основного блока не означает пустоту", async () => {
  const { searchDns } = await adapter();
  const result = await searchDns(query, 1, ioFor(documentOf([tile()])).io);
  expect(result.status).toBe("unrecognized"); expect(result.reasons).toContain("layout_unknown");
});
test("differentCity: чужой город не присваивается запросу", async () => {
  const { searchDns } = await adapter();
  const result = await searchDns(query, 1, ioFor(documentOf([listing()], "Казань")).io);
  expect(result.status).toBe("manual_check"); expect(result.offers[0]?.city).toBe("Казань"); expect(result.offers[0]?.inStock).toBeNull();
});
test("обычная цена без рассрочки, безопасная ссылка и реальная фильтрация транспорта", async () => {
  const { searchDns, readDnsCard } = await adapter();
  const result = await searchDns(query, 2, ioFor(documentOf([listing(), n("a", { class: "pagination-widget__page-link_next", href: "/search/?q=кабель&p=2" })]), { transport: true }).io);
  expect(result.offers[0]?.priceKopecks).toBe(129900); expect(result.offers[0]?.url).toBe(url); expect(result.hasNextPage).toBe(false);
  const cardResult = await readDnsCard(ref, ioFor(documentOf([card()]), { transport: true }).io);
  expect(cardResult.status).toBe("ok");
  if (cardResult.status === "ok") { expect(cardResult.offer.sku).toBe("1234567"); expect(cardResult.offer.inStock).toBe(false); expect(cardResult.offer.orderable).toBe(true); }
});
test("missingWrappedCount: неизвестная упаковка не становится нулём", async () => {
  const { readDnsDetails } = await adapter();
  const result = await readDnsDetails(ref, ioFor(documentOf([card([stock()])]), { transport: true }).io);
  expect(result.status).toBe("ok");
  if (result.status === "ok") { expect(result.stores[0]?.maxCountWithWrapped).toBeNull(); expect(result.stores[0]?.maxCount).toBe(1); expect(result.storesComplete).toBe(false); }
});
for (const cityId of [null, "invalid-city"]) test(`dns_details: fallback без валидного города ${cityId} не подтверждает магазины`, async () => {
  const { readDnsDetails } = await adapter();
  const block = JSON.parse(stock().text);
  block.cityId = cityId; block.shops[0].cityId = cityId;
  const doc = documentOf([card([n("script", { type: "application/json" }, JSON.stringify(block))])]);
  if (cityId === null) delete doc.children[0].attrs["data-city-id"];
  else doc.children[0].attrs["data-city-id"] = cityId;
  let calls = 0;
  const result = await readDnsDetails({ ...ref, cityId: undefined }, ioFor(doc, { transport: true, network: async () => { calls++; return Response.json({}); } }).io);
  expect(result.status).toBe("ok");
  if (result.status === "ok") {
    expect(result.stores).toEqual([]);
    expect(result.weeklyPrices).toBeNull();
    expect(result.reasons).toContain("details_context_unavailable");
    expect(result.evidence.some(item => item.field === "stores")).toBe(false);
  }
  expect(calls).toBe(0);
});

test("displayOnly: витрина, упаковка и будущий заказ различаются", async () => {
  const { readDnsDetails } = await adapter();
  const result = await readDnsDetails(ref, ioFor(documentOf([card([stock(0)])])).io);
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.stores[0]).toEqual({ storeId: "store-a", name: "Магазин A", maxCount: 1, maxCountWithWrapped: 0, displayCount: 1, onOrder: true });
});
test("weeklyNotCurrent: недельное среднее не заменяет текущую цену", async () => {
  const { readDnsCard, readDnsDetails } = await adapter();
  const io = ioFor(documentOf([card([stock(2, 3)], "")])).io;
  const result = await readDnsDetails(ref, io); const offer = await readDnsCard(ref, io);
  expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.weeklyPrices).toEqual([{ week: "Неделя 1", averageKopecks: 99900 }]);
  expect(offer.status).toBe("ok"); if (offer.status === "ok") expect(offer.offer.priceKopecks).toBeNull();
});
test("идентичность GUID, кода, артикула и города не переносится с соседнего товара", async () => {
  const { readDnsCard, readDnsDetails } = await adapter();
  for (const changed of [{ guid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }, { sku: "7654321" }, { productId: "0000000000000000" }, { cityId: "city-b" }, { article: "OTHER" }]) {
    const io = ioFor(documentOf([card([stock()])])).io;
    expect(await readDnsCard({ ...ref, ...changed }, io)).toEqual({ status: "unrecognized", reason: "identity_mismatch" });
    expect(await readDnsDetails({ ...ref, ...changed }, io)).toEqual({ status: "unrecognized", reason: "identity_mismatch" });
  }
});
test("границы origin и неизвестные данные не читаются повторно", async () => {
  const { searchDns, readDnsDetails } = await adapter();
  for (const options of [{ origin: "https://example.org" }, { drift: true }]) {
    const result = await searchDns(query, 1, ioFor(documentOf([listing()]), options).io);
    expect(result.stopped?.reason).toBe("origin_changed");
  }
  const result = await readDnsDetails(ref, ioFor(documentOf([card()])).io);
  expect(result.status).toBe("ok"); if (result.status === "ok") { expect(result.weeklyPrices).toBeNull(); expect(result.stores).toEqual([]); expect(result.reasons).toContain("stock_unavailable"); }
});
test("подмена URL и выход за лимит страниц не вызывают чтение", async () => {
  const { searchDns, readDnsCard } = await adapter(); const { io, requests } = ioFor(documentOf([]));
  expect((await searchDns(query, 3, io)).status).toBe("unrecognized");
  expect((await readDnsCard({ ...ref, url: "https://example.org/product/12345678abcdd582/" }, io)).status).toBe("blocked");
  expect(requests).toEqual([]);
});

test("GUID выдачи должен соответствовать ссылке, а рекомендации внутри карточки не дают цену", async () => {
  const { searchDns, readDnsCard } = await adapter();
  const result = await searchDns(query, 1, ioFor(documentOf([listing([tile("aaaaaaaaaaaaaaaa")])])).io);
  expect(result.offers).toEqual([]);
  const offer = await readDnsCard(ref, ioFor(documentOf([card([n("aside", { class: "recommendations" }, "", [n("div", { class: "product-buy__price" }, "99 ₽")])], "")])).io);
  expect(offer.status).toBe("ok"); if (offer.status === "ok") expect(offer.offer.priceKopecks).toBeNull();
});
test("история и магазины имеют собственные доказательства", async () => {
  const { readDnsDetails } = await adapter();
  const details = await readDnsDetails(ref, ioFor(documentOf([card([stock(2, 3)])])).io);
  expect(details.status).toBe("ok");
  if (details.status === "ok") {
    expect(details.evidence.some(e => e.field === "weeklyPrices" && e.url === url)).toBe(true);
    expect(details.evidence.some(e => e.field === "stores" && e.url === url)).toBe(true);
  }
});

test("dns_details: документированные POST читают магазины и историю только текущего GUID и города", async () => {
  const { readDnsDetails, readDnsCard } = await adapter();
  const calls: string[] = [];
  const network = async (address: string, init: RequestInit) => {
    calls.push(address);
    expect(init.method).toBe("POST"); expect(init.credentials).toBe("same-origin"); expect(init.redirect).toBe("manual");
    expect(init.headers ?? {}).not.toHaveProperty("Cookie"); expect(init.headers ?? {}).not.toHaveProperty("X-CSRF-Token");
    if (address === `${origin}/pickup/v1/shops-avail-by-partition`) {
      expect(JSON.parse(init.body as string)).toEqual({ siteId: "8c2e120b-8732-48a7-8178-0e04d47962d8", cityId: "11111111-2222-3333-4444-555555555555", products: [{ id: guid, count: 1 }], limit: 100, offset: 0, dl: false });
      return Response.json({ shops: [{ id: "store-b", title: "Магазин B", cityId: "11111111-2222-3333-4444-555555555555", address: "Не выдавать", showcases: [{ productId: guid, count: 1 }] }], avail: { products: [{ productId: guid, branches: [{ branchId: "store-b", maxCount: 3, maxCountWithWrapped: 2, when: "now" }] }] }, ignored: "Не выдавать" });
    }
    expect(address).toBe(`${origin}/catalog/product/get-product-price-history/`);
    expect(init.body).toBeInstanceOf(FormData); expect((init.body as FormData).get("productId")).toBe(guid);
    return Response.json({ result: true, data: { groups: [{ points: [{ label: "Неделя 2", priceNum: 799.9 }] }], ignored: "Не выдавать" } });
  };
  const details = await readDnsDetails(ref, ioFor(documentOf([card()]), { network, transport: true }).io);
  expect(details.status).toBe("ok");
  if (details.status === "ok") {
    expect(details.stores).toEqual([{ storeId: "store-b", name: "Магазин B", maxCount: 3, maxCountWithWrapped: 2, displayCount: 1, onOrder: false }]);
    expect(details.weeklyPrices).toEqual([{ week: "Неделя 2", averageKopecks: 79990 }]);
    expect(JSON.stringify(details)).not.toContain("Не выдавать");
  }
  expect(calls).toEqual([`${origin}/pickup/v1/shops-avail-by-partition`, `${origin}/catalog/product/get-product-price-history/`]);
  calls.length = 0;
  await readDnsCard(ref, ioFor(documentOf([card()]), { network }).io);
  expect(calls).toEqual([]);
});
test("dns_details: отказ не повторяется и не выдаёт тело, капча останавливает дальнейшие запросы", async () => {
  const { readDnsDetails } = await adapter();
  for (const challenge of [false, true]) {
    const calls: string[] = [];
    const result = await readDnsDetails(ref, ioFor(documentOf([card()]), { network: async address => {
      calls.push(address); return new Response(challenge ? '<script src="qrator.js"></script>' : "Не выдавать", { status: 403 });
    } }).io);
    expect(calls).toEqual([`${origin}/pickup/v1/shops-avail-by-partition`]);
    if (challenge) expect(result.status).toBe("paused");
    else {
      expect(result.status).toBe("ok");
      if (result.status === "ok") { expect(result.stores).toEqual([]); expect(result.weeklyPrices).toBeNull(); expect(result.reasons).toContain("details_denied"); }
    }
    expect(JSON.stringify(result)).not.toContain("Не выдавать");
  }
});
test("dns_details: чужой GUID или город в ответе не принимается, неизвестный контекст не делает POST", async () => {
  const { readDnsDetails } = await adapter();
  for (const foreign of ["product", "city"]) {
    const calls: string[] = [];
    const result = await readDnsDetails(ref, ioFor(documentOf([card()]), { network: async address => {
      calls.push(address);
      return Response.json({ shops: [{ id: "s", title: "Магазин", cityId: foreign === "city" ? "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" : "11111111-2222-3333-4444-555555555555" }], avail: { products: [{ productId: foreign === "product" ? "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" : guid, branches: [{ branchId: "s", maxCount: 2 }] }] } });
    } }).io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") { expect(result.stores).toEqual([]); expect(result.reasons).toContain("details_identity_mismatch"); }
    expect(calls).toHaveLength(1);
  }
  const calls: string[] = [];
  const result = await readDnsDetails(ref, ioFor(documentOf([card()]), { config: {}, network: async address => { calls.push(address); return Response.json({}); } }).io);
  expect(calls).toEqual([]); expect(result.status).toBe("ok");
  if (result.status === "ok") expect(result.reasons).toContain("details_context_unavailable");
});

test("dns_details: редирект и превышение лимита не продолжают чтение", async () => {
  const { readDnsDetails } = await adapter();
  for (const [reason, response] of [
    ["details_redirect", new Response(null, { status: 302, headers: { Location: "https://example.org/" } })],
    ["details_too_large", new Response("x".repeat(1024 * 1024 + 1))],
  ] as const) {
    const calls: string[] = [];
    const result = await readDnsDetails(ref, ioFor(documentOf([card()]), { network: async address => { calls.push(address); return response; } }).io);
    expect(result.status).toBe("ok");
    if (result.status === "ok") { expect(result.reasons).toContain(reason); expect(result.stores).toEqual([]); expect(result.weeklyPrices).toBeNull(); }
    expect(calls).toHaveLength(1);
  }
});
test("dns_details: явный вход сохраняет паузу без второго POST", async () => {
  const { readDnsDetails } = await adapter();
  let calls = 0;
  const result = await readDnsDetails(ref, ioFor(documentOf([card()]), { network: async () => { calls++; return new Response('<form action="/login/"></form>', { status: 401 }); } }).io);
  expect(result.status).toBe("paused");
  if (result.status === "paused") expect(result.paused.reason).toBe("login");
  expect(calls).toBe(1);
});

test("dns_details: замена карточки во время ответа останавливает второй запрос", async () => {
  const { readDnsDetails } = await adapter();
  const doc = documentOf([card()]);
  let calls = 0;
  const result = await readDnsDetails(ref, ioFor(doc, { network: async () => {
    calls++;
    doc.children[1] = card(); doc.children[1].parentElement = doc;
    return Response.json({ shops: [], avail: { products: [{ productId: guid, branches: [] }] } });
  } }).io);
  expect(result.status).toBe("stopped");
  if (result.status === "stopped") expect(result.reason).toBe("uncertain_outcome");
  expect(calls).toBe(1);
});
