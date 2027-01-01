import { readAddress } from "../http.ts";
import type { CardResult, Listing, Offer, OfferRef, PageRead, Query, ShoppingIO } from "../types.ts";

// Форматы SSR и ролей цен: ru-marketplace-mcp, yandex_connector/ssr.py, caece91
// Статический код одинаков для анонимного HTML и DOM, данные не становятся исходным кодом
const MARKET_EXTRACTOR = String.raw`function () {
  if (location.origin !== "https://market.yandex.ru") return { origin: location.origin, status: "ok", data: {} };
  const obj = value => value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  const list = value => Array.isArray(value) ? value : [];
  const text = value => typeof value === "string" && value.length <= 2000 ? value : null;
  const id = value => (typeof value === "string" || typeof value === "number") && /^[A-Za-z0-9_-]{1,100}$/.test(String(value)) ? String(value) : null;
  const money = value => {
    if (typeof value === "string") {
      if (!/^(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})*|\d+)(?:[.,]\d{1,2})?$/.test(value)) return null;
      value = Number(value.replace(/[ \u00a0\u202f]/g, "").replace(",", "."));
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
    const kopecks = Math.round(value * 100);
    return Number.isSafeInteger(kopecks) && Math.abs(value * 100 - kopecks) < 0.0001 ? kopecks : null;
  };
  const safeUrl = value => {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value, "https://market.yandex.ru");
      if (url.origin !== "https://market.yandex.ru" || url.username || url.password || url.port || /[\\\x00-\x20]/.test(value)) return null;
      if (!/^\/(?:product--[\p{L}\p{N}_-]{1,200}\/\d{1,20}|(?:card|product)\/[\p{L}\p{N}_-]{1,200}\/\d{1,20}|product\/\d{1,20})\/?$/u.test(decodeURIComponent(url.pathname))) return null;
      const seen = new Set();
      for (const [key, val] of [...url.searchParams]) {
        if (!["sku", "uniqueId", "offerid", "wareId", "nid", "do-waremd5"].includes(key)) { url.searchParams.delete(key); continue; }
        if (seen.has(key) || !id(val) || (key === "do-waremd5" && !/^[A-Za-z0-9_-]{22}$/.test(val))) return null;
        seen.add(key);
      }
      const offerIds = ["wareId", "offerid", "do-waremd5"].map(key => url.searchParams.get(key)).filter(value => value !== null);
      if (new Set(offerIds).size > 1) return null;
      url.hash = "";
      return url.href;
    } catch { return null; }
  };
  const finish = (status, data) => {
    if (location.origin !== "https://market.yandex.ru") return { origin: location.origin, status: "ok", data: {} };
    return { origin: location.origin, status, data };
  };
  const body = document.body?.innerText || "";
  if (/SmartCaptcha|\/showcaptcha|checkbox_captcha/.test(body) || document.querySelector('iframe[src*="captcha"], form[action*="showcaptcha"], .CheckboxCaptcha')) return finish("captcha", {});
  if (document.querySelector('form[action*="passport.yandex"], [data-zone-name="login"]')) return finish("login", {});
  for (const dialog of document.querySelectorAll('dialog, [role="dialog"], [role="alertdialog"]')) {
    let hidden = false;
    try {
      const role = dialog.getAttribute("role");
      const modal = dialog.getAttribute("aria-modal");
      const native = dialog.matches?.("dialog") === true;
      const hiddenRoleTemplate = role === "dialog" && [null, "false"].includes(modal) && !native;
      const closedNativeTemplate = native && role === null && modal === null && dialog.open === false &&
        dialog.matches(":modal") === false && !!dialog.closest?.("header") &&
        typeof dialog.getClientRects === "function" && dialog.getClientRects().length === 0;
      hidden = (hiddenRoleTemplate || closedNativeTemplate) && typeof dialog.checkVisibility === "function" &&
        dialog.checkVisibility({ opacityProperty: true, visibilityProperty: true }) === false;
    } catch { /* Неопределённое состояние диалога останавливает чтение */ }
    if (!hidden) return finish("dialog", {});
  }
  const merged = Object.create(null);
  let searchCollections = null;
  let score = 0;
  for (const node of document.querySelectorAll('noframes[data-apiary="patch"]')) {
    let patch;
    try { patch = obj(JSON.parse(node.textContent || "")); } catch { continue; }
    for (const [name, entities] of Object.entries(obj(patch.collections))) {
      const slot = merged[name] || (merged[name] = Object.create(null));
      for (const [key, value] of Object.entries(obj(entities))) {
        if (Object.keys(obj(value)).length) slot[key] = { ...obj(slot[key]), ...obj(value) };
      }
    }
    for (const widget of Object.values(obj(patch.widgets))) for (const path of Object.values(obj(widget))) {
      const collections = obj(obj(path).options).collections;
      const count = Object.keys(obj(obj(collections).productSnippet)).length + Object.keys(obj(obj(collections).productShowPlace)).length;
      if (count > score) { searchCollections = collections; score = count; }
    }
  }
  const offers = [];
  const seen = new Set();
  const add = (row, rawUrl) => {
    const url = safeUrl(rawUrl);
    if (!url || !text(row.title)) return;
    const ware = new URL(url).searchParams.get("do-waremd5");
    if (ware !== null && id(row.offerId) !== ware) return;
    const normalized = {
      url, title: text(row.title), productId: id(row.productId), sku: id(row.sku), sellerId: id(row.sellerId), offerId: id(row.offerId),
      model: text(row.model), manufacturer: text(row.manufacturer), article: text(row.article), variant: text(row.variant),
      city: row.city ?? null, priceKopecks: row.priceKopecks ?? null, conditionalPrice: row.conditionalPrice ?? null, feeKopecks: row.feeKopecks ?? null,
      inStock: typeof row.inStock === "boolean" ? row.inStock : null, orderable: typeof row.orderable === "boolean" ? row.orderable : null,
      evidence: row.evidence ?? [],
    };
    const key = JSON.stringify([url, normalized.productId, normalized.sku, normalized.sellerId, normalized.offerId, normalized.variant]);
    if (seen.has(key)) return;
    seen.add(key);
    offers.push(normalized);
  };
  const additional = (payload, role) => list(payload.additionalPrices).find(entry => obj(entry).priceType === role);
  const conditional = value => {
    const kopecks = money(value);
    return kopecks === null ? null : { kopecks, condition: "Оплата Яндекс Пэй" };
  };
  if (location.pathname === "/search") {
    const collections = searchCollections || merged;
    const visible = Object.values(obj(collections.visibleSearchResult)).filter(value => Object.keys(obj(value)).length);
    if (visible.length === 1 && [0, "0"].includes(visible[0].total)) return finish("ok", { status: "empty", offers: [], hasNextPage: false });
    const snippets = obj(collections.productSnippet);
    const places = obj(collections.productShowPlace);
    let ordered = Object.values(places);
    const ids = Object.values(obj(collections.searchResult)).flatMap(result => list(obj(result).visibleEntityIds));
    if (ids.length) ordered = ids.map(key => places[obj(obj(collections.visibleEntity)[key]).productShowPlaceId]).filter(Boolean);
    for (const place of ordered) {
      const snippet = obj(snippets[place.productSnippetId]);
      const payload = obj(snippet.productPayload);
      const baobab = obj(snippet.baobabPayload);
      const offerPlace = obj(obj(collections.offerShowPlace)[place.defaultOfferShowPlaceId]);
      const offerKey = offerPlace.offerId || String(place.productSnippetId || "").replace(/^prime-/, "");
      const offer = obj(obj(collections.offer)[offerKey]);
      const product = obj(obj(collections.product)[place.productId]);
      const discount = additional(baobab, "withDiscount");
      const cartPrice = obj(obj(payload.cartButton).price).valueFmt;
      const rawPrice = cartPrice ?? obj(discount).priceValue;
      const vendor = obj(obj(collections.vendor)[offer.vendorId]);
      add({
        productId: place.productId, sku: offer.skuId ?? baobab.marketSku, offerId: baobab.wareId ?? offer.wareId ?? offer.id,
        sellerId: offer.supplierId ?? baobab.supplierId ?? baobab.shopId, title: obj(payload.title).value ?? obj(product.titles).raw ?? obj(offer.titles).raw,
        manufacturer: vendor.name, model: product.model, article: offer.article, variant: offer.variant,
        priceKopecks: money(rawPrice), conditionalPrice: conditional(obj(obj(obj(payload.price).actualPrice).amount).intPart ?? obj(additional(baobab, "yaBank")).priceValue),
        inStock: obj(offer.delivery).inStock,
      }, obj(place.urls).direct);
    }
    if (!offers.length) for (const node of document.querySelectorAll('[data-zone-name="productSnippet"]')) {
      let payload;
      try { payload = obj(JSON.parse(node.getAttribute("data-zone-data") || "")); } catch { continue; }
      if (payload.type !== "offer") continue;
      const discount = additional(payload, "withDiscount");
      const badged = list(payload.featureBadges).some(badge => String(obj(badge).badgeType).endsWith("DiscountTokenType"));
      let price = null;
      if (discount) price = money(discount.priceValue);
      else if (!badged) price = money(payload.price);
      add({
        productId: payload.oskuId ?? payload.modelId, sku: payload.marketSku, sellerId: payload.supplierId ?? payload.shopId,
        offerId: payload.wareId, title: payload.title, priceKopecks: price,
        conditionalPrice: conditional(obj(additional(payload, "yaBank")).priceValue), inStock: payload.isAvailable,
      }, node.querySelector('a[href]')?.getAttribute("href"));
    }
    return finish("ok", { status: offers.length ? "candidates" : "unrecognized", offers, hasNextPage: visible.length === 1 && visible[0].hasNextPage === true });
  }
  const address = new URL(location.href);
  const ware = address.searchParams.get("do-waremd5") ?? address.searchParams.get("wareId") ?? address.searchParams.get("offerid");
  const primaryActions = document.querySelectorAll('[data-auto="default-offer-actions"]');
  if (address.searchParams.has("do-waremd5") || primaryActions.length) {
    const unknown = () => finish("ok", { status: "unrecognized", offers: [], hasNextPage: false });
    if (ware === null || !/^[A-Za-z0-9_-]{22}$/.test(ware) || safeUrl(location.href) !== address.href) return unknown();
    const products = [];
    for (const node of document.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try { data = JSON.parse(node.textContent || ""); } catch { continue; }
      for (const row of Array.isArray(data) ? data : [data, ...list(obj(data)["@graph"])]) {
        if (obj(row)["@type"] === "Product") products.push(row);
      }
    }
    if (products.length !== 1) return unknown();
    const product = products[0];
    const sale = obj(product.offers);
    const sku = id(product.sku);
    const saleUrl = safeUrl(sale.url);
    const saleAddress = saleUrl ? new URL(saleUrl) : null;
    if (!sku || !text(product.name) || !saleAddress || saleAddress.pathname !== address.pathname) return unknown();
    const primary = [];
    for (const actions of primaryActions) {
      const snippet = actions.closest('[data-zone-name="productSnippet"]');
      if (!snippet) continue;
      let payload;
      try { payload = obj(JSON.parse(snippet.getAttribute("data-zone-data") || "")); } catch { continue; }
      if (id(payload.wareId) !== ware || id(payload.marketSku) !== sku) return unknown();
      const productId = address.pathname.match(/\/(\d+)\/?$/)?.[1];
      const sellerId = id(payload.supplierId ?? payload.shopId);
      if (!sellerId || (payload.oskuId != null && id(payload.oskuId) !== productId)) return unknown();
      const saleIdentity = { sku, uniqueId: sellerId, wareId: ware, offerid: ware, "do-waremd5": ware, nid: address.searchParams.get("nid") };
      if ([...saleAddress.searchParams].some(([key, value]) => saleIdentity[key] !== value)) return unknown();
      if ([['sku', sku], ['uniqueId', sellerId], ['wareId', ware], ['offerid', ware]].some(([key, value]) => address.searchParams.has(key) && address.searchParams.get(key) !== value)) return unknown();
      const rolePrice = role => {
        const rows = list(payload.additionalPrices).filter(entry => obj(entry).priceType === role);
        return rows.length === 1 ? money(obj(rows[0]).priceValue) : null;
      };
      // JSON-LD описывает товар, но его цена и наличие не привязаны к продавцу
      const priceKopecks = rolePrice("withDiscount");
      const pay = rolePrice("yaBank");
      const buttons = [...actions.querySelectorAll('button[data-auto="default-offer-buy-now-button"]')].filter(button => /^(?:Купить сейчас|В корзину|Купить)$/u.test(text(button.textContent)?.trim() || ""));
      let orderable = null;
      if (buttons.length === 1) {
        const button = buttons[0];
        orderable = typeof button.checkVisibility === "function" && button.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) && !button.matches(":disabled") && !button.closest('[inert], [aria-disabled="true"], [aria-hidden="true"]');
      }
      primary.push({ productId, sku, sellerId, offerId: ware, title: product.name, manufacturer: obj(product.brand).name ?? text(product.brand), priceKopecks, conditionalPrice: pay === null ? null : { kopecks: pay, condition: "Оплата Яндекс Пэй" }, orderable });
    }
    if (!primary.length) return unknown();
    const selected = primary[0];
    const identity = row => JSON.stringify([row.productId, row.sku, row.sellerId, row.offerId, row.priceKopecks, row.conditionalPrice]);
    if (primary.some(row => identity(row) !== identity(selected))) return unknown();
    selected.orderable = primary.some(row => row.orderable === true) ? true : selected.orderable;
    const regions = [];
    for (const node of document.querySelectorAll('[data-zone-name="deliveryPoint"]')) {
      try { regions.push(obj(JSON.parse(node.getAttribute("data-zone-data") || "")).regionId); } catch { regions.push(null); }
    }
    selected.city = regions.length && regions.every(region => region === 213) ? "Москва" : null;
    add(selected, location.href);
    return finish("ok", { status: offers.length ? "candidates" : "unrecognized", offers, hasNextPage: false });
  }
  const identify = row => {
    const baobab = obj(row.baobab);
    return {
      productId: id(baobab.productId ?? row.productId), sku: id(baobab.skuId ?? row.skuId ?? row.marketSku),
      offerId: id(baobab.wareId ?? baobab.offerId ?? row.wareId ?? row.offerId),
      sellerId: id(baobab.supplierId ?? row.supplierId ?? row.shopId), variant: text(baobab.variant ?? row.variant),
    };
  };
  const identities = Object.values(obj(merged.allPrices)).filter(value => Object.keys(obj(value)).length).map(identify);
  const expected = {
    productId: address.pathname.match(/\/(\d+)\/?$/)?.[1], sku: address.searchParams.get("sku"),
    sellerId: address.searchParams.get("uniqueId"), offerId: address.searchParams.get("wareId") ?? address.searchParams.get("offerid"),
  };
  let candidates = identities;
  if (identities.length > 1) candidates = identities.filter(identity => Object.entries(expected).every(([key, value]) => value == null || identity[key] === value));
  if (candidates.length !== 1) return finish("ok", { status: "unrecognized", offers: [], hasNextPage: false });
  const primary = candidates[0];
  const linked = collection => {
    const rows = Object.values(obj(collection)).filter(value => Object.keys(obj(value)).length);
    const matches = rows.filter(row => {
      const identity = identify(row);
      const keys = Object.keys(primary).filter(key => primary[key] !== null && identity[key] !== null);
      if (keys.some(key => primary[key] !== identity[key])) return false;
      if (identities.length === 1 && rows.length === 1) return true;
      if (!keys.length) return false;
      const owners = identities.filter(owner => keys.every(key => owner[key] === null || owner[key] === identity[key]));
      return owners.length === 1 && owners[0] === primary;
    });
    return matches.length === 1 ? matches[0] : {};
  };
  const title = linked(merged.titleV2);
  const price = linked(merged.price);
  const regular = list(price.oldPrices).find(item => obj(item).type === "regular");
  const shop = linked(merged.shopInfo);
  const offer = linked(merged.offer);
  const stockIdentity = identify(offer);
  const stockBound = ["sku", "offerId", "sellerId"].every(key => primary[key] !== null && stockIdentity[key] === primary[key]);
  const mainPrice = obj(price.mainPrice);
  const conditions = { city: null, orderable: null, feeKopecks: null, evidence: [] };
  const cities = document.querySelectorAll('header [aria-label="Город"]');
  if (cities.length === 1) {
    const city = text(cities[0].textContent)?.trim();
    if (city && city.length <= 80 && /^[\p{L}][\p{L} '-]*$/u.test(city) && !/(?:улица|проспект|переулок|шоссе|набережная|адрес|доставка|пункт выдачи)/iu.test(city)) conditions.city = city;
  }
  // Поддержанные семантические области, не обещание текущей разметки витрины
  const products = document.querySelectorAll('main [itemscope][itemtype="https://schema.org/Product"]');
  if (products.length === 1 && products[0].querySelector('[itemprop="sku"]')?.getAttribute("content") === primary.sku) {
    const product = products[0];
    const sale = product.querySelectorAll('[itemprop="offers"][itemscope][itemtype="https://schema.org/Offer"]');
    const saleUrl = sale.length === 1 ? safeUrl(sale[0].getAttribute("itemid")) : null;
    const saleAddress = saleUrl ? new URL(saleUrl) : null;
    const saleBound = saleAddress && primary.sku && primary.sellerId && primary.offerId &&
      saleAddress.searchParams.get("sku") === primary.sku && saleAddress.searchParams.get("uniqueId") === primary.sellerId &&
      (saleAddress.searchParams.get("wareId") ?? saleAddress.searchParams.get("offerid")) === primary.offerId;
    if (saleBound && saleUrl === safeUrl(location.href)) {
      const buttons = [...sale[0].querySelectorAll("button")].filter(button =>
        /^(?:В корзину|Купить)$/u.test(text(button.textContent)?.trim() || "") &&
        typeof button.checkVisibility === "function" && button.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }));
      if (buttons.length === 1) conditions.orderable = !buttons[0].matches(":disabled") && !buttons[0].closest('[inert], [aria-disabled="true"], [aria-hidden="true"]');
      const fees = sale[0].querySelectorAll('[aria-label="Все обязательные сборы"]');
      const fee = fees.length === 1 ? text(fees[0].textContent)?.trim() : null;
      if (fee && /^(?:\d[\d \u00a0\u202f]*)(?:[.,]\d{1,2})?\s*₽$/.test(fee)) conditions.feeKopecks = money(fee.replace(/\s*₽$/, ""));
      const rows = product.querySelectorAll('dl[aria-label="Характеристики"] > div');
      if (rows.length <= 100) for (const row of rows) {
        const field = text(row.querySelector("dt")?.textContent)?.trim();
        const value = text(row.querySelector("dd")?.textContent)?.trim();
        if (field && field.length <= 100 && /^[\p{L}\p{N} ()/-]+$/u.test(field) && !/адрес|телефон|почт|email|e-mail|аккаунт|профил|получател|покупател|фио|парол|токен|cookie|доставк|владелец|account|address|phone|token|password|recipient|customer|user|session|secret|authorization|имя|фамили|отчеств|логин|паспорт/iu.test(field) && value && value.length <= 200 && !/[@<>\x00-\x1f\x7f]|https?:|(?:улица|проспект|квартира)\s|\+\d[\d ()-]{8}/iu.test(value)) conditions.evidence.push({ field, value });
      }
    }
  }
  add({
    productId: primary.productId, sku: primary.sku, offerId: primary.offerId, sellerId: primary.sellerId ?? shop.shopId,
    title: title.title, manufacturer: obj(title.vendor).name, model: title.model, article: title.article, variant: title.variant,
    priceKopecks: money(obj(obj(regular).price).value), conditionalPrice: mainPrice.subtype === "ya-card" ? conditional(obj(mainPrice.price).value) : null,
    inStock: stockBound ? obj(offer.delivery).inStock : null,
    ...conditions,
  }, location.href);
  return finish("ok", { status: offers.length ? "candidates" : "unrecognized", offers, hasNextPage: false });
}`;

const extract = new Function("document", "location", `return (${MARKET_EXTRACTOR})();`) as (document: unknown, location: URL) => { status: string; data: unknown };
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const nullableText = (value: unknown): string | null => typeof value === "string" && value.length <= 2000 ? value : null;
const nullableMoney = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function decodeOffers(fields: unknown, checkedAt: string): Offer[] {
  const data = record(fields);
  if (!Array.isArray(data.offers)) return [];
  return data.offers.flatMap((value: unknown): Offer[] => {
    const row = record(value);
    if (typeof row.url !== "string" || !readAddress({ source: "yandex_market", operation: "card", url: row.url }) || typeof row.title !== "string" || !row.title || row.title.length > 2000) return [];
    const pay = record(row.conditionalPrice);
    const kopecks = nullableMoney(pay.kopecks);
    const offer: Offer = {
      source: "yandex_market", url: row.url, title: row.title,
      productId: nullableText(row.productId), sku: nullableText(row.sku), model: nullableText(row.model), manufacturer: nullableText(row.manufacturer),
      article: nullableText(row.article), variant: nullableText(row.variant), sellerId: nullableText(row.sellerId), offerId: nullableText(row.offerId),
      city: nullableText(row.city), priceKopecks: nullableMoney(row.priceKopecks), conditionalPrice: kopecks !== null && pay.condition === "Оплата Яндекс Пэй" ? { kopecks, condition: pay.condition } : null,
      feeKopecks: nullableMoney(row.feeKopecks), inStock: typeof row.inStock === "boolean" ? row.inStock : null, orderable: typeof row.orderable === "boolean" ? row.orderable : null,
      checkedAt, evidence: [],
    };
    if (Array.isArray(row.evidence) && row.evidence.length <= 100) for (const item of row.evidence) {
      const entry = record(item);
      if (typeof entry.field === "string" && entry.field.length <= 100 && /^[\p{L}\p{N} ()/-]+$/u.test(entry.field) && !/адрес|телефон|почт|email|e-mail|аккаунт|профил|получател|покупател|фио|парол|токен|cookie|доставк|владелец|account|address|phone|token|password|recipient|customer|user|session|secret|authorization|имя|фамили|отчеств|логин|паспорт/iu.test(entry.field) && typeof entry.value === "string" && entry.value.length <= 200 && !/[@<>\x00-\x1f\x7f]|https?:|(?:улица|проспект|квартира)\s|\+\d[\d ()-]{8}/iu.test(entry.value)) offer.evidence.push({ field: entry.field, value: entry.value, url: offer.url, checkedAt });
    }
    for (const field of ["productId", "sku", "sellerId", "offerId", "model", "manufacturer", "article", "variant", "city", "priceKopecks", "feeKopecks", "inStock", "orderable"] as const) {
      if (offer[field] !== null) offer.evidence.push({ field, value: String(offer[field]), url: offer.url, checkedAt });
    }
    return [offer];
  });
}

function listing(fields: unknown, page: number, checkedAt: string): Listing {
  const data = record(fields);
  const offers = decodeOffers(data, checkedAt);
  const status = offers.length ? "candidates" : "unrecognized";
  return { source: "yandex_market", status: data.status === "empty" ? "empty" : status, offers: data.status === "empty" ? [] : offers, page, hasNextPage: page === 1 && data.hasNextPage === true, checkedAt, reasons: [], evidence: [] };
}

function unescapeAttribute(value: string): string {
  return value.replace(/&(?:(?:quot|apos|amp|lt|gt|Tab|NewLine);|#(?:x[\da-f]+|\d+);?)/gi, entity => {
    const named: Record<string, string> = { "&quot;": '"', "&apos;": "'", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&tab;": "\t", "&newline;": "\n" };
    const normalized = entity.toLowerCase();
    if (named[normalized]) return named[normalized];
    const hex = normalized.startsWith("&#x");
    const code = parseInt(entity.slice(hex ? 3 : 2), hex ? 16 : 10);
    if (code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\ufffd";
    return String.fromCodePoint(code);
  });
}

// HTTP не доказывает видимость DOM: разрешён только структурно закрытый header-шаблон
function httpDialogBlocked(tags: RegExpMatchArray[]): boolean {
  const stack: string[] = [];
  const voidTags: Record<string, true> = { area: true, base: true, br: true, col: true, embed: true, hr: true, img: true, input: true, link: true, meta: true, param: true, source: true, track: true, wbr: true };
  let sawDialog = false;
  for (const [tag] of tags) {
    const opening = tag.match(/^<\/?([a-z][\w-]*)/i)!;
    const name = opening[1].toLowerCase();
    const closing = tag.startsWith("</");
    const attributes = new Map<string, string | null>();
    let rest = tag.slice(opening[0].length, -1);
    if (closing && rest.trim()) return true;
    if (!closing) {
      while (rest.trim() && rest.trim() !== "/") {
        const attribute = rest.match(/^\s+([^\s=<>/'"]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s<>`'"]+)))?/);
        if (!attribute) return true;
        const key = attribute[1].toLowerCase();
        if (attributes.has(key)) return true;
        attributes.set(key, attribute[2] ?? attribute[3] ?? attribute[4] ?? null);
        rest = rest.slice(attribute[0].length);
      }
      if (attributes.has("role")) {
        const role = unescapeAttribute(attributes.get("role") ?? "").toLowerCase().trim();
        const tokens = role.split(/[\t\n\f\r ]+/);
        if (tokens.some(token => !/^[a-z][a-z0-9-]*$/.test(token) || token === "dialog" || token === "alertdialog")) return true;
      }
    }
    if (name === "dialog" && !closing) {
      sawDialog = true;
      if (!stack.includes("header") || stack.includes("dialog") || /\/\s*>$/.test(tag)) return true;
      if ([...attributes.keys()].some(key => !["class", "aria-labelledby"].includes(key))) return true;
      if ([...attributes.values()].some(value => value === null)) return true;
    }
    if (closing) {
      if (name === "dialog" && stack.at(-1) !== "dialog") return true;
      if (stack.length) {
        if (stack.at(-1) !== name) return true;
        stack.pop();
      }
    } else if (name === "header" || stack.length) {
      if (name === "header" && stack.length && stack.at(-1) !== "dialog") return true;
      if (!Object.hasOwn(voidTags, name)) stack.push(name);
    }
  }
  return sawDialog && stack.length !== 0;
}

// Script закрывается по правилам HTML, даже если закрывающий тег оказался в JS-строке
function rawTextEnd(html: string, start: number, name: string): number {
  const boundary = name === "script" ? /<!--|-->|<\/?script(?=[\t\n\f\r />])/gi : new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi");
  boundary.lastIndex = start;
  let state: "normal" | "escaped" | "double" = "normal";
  for (let match = boundary.exec(html); match; match = boundary.exec(html)) {
    const token = match[0].toLowerCase();
    if (name !== "script") return match.index;
    if (token === "<!--") {
      if (state === "normal") state = "escaped";
      // Дефисы также начинают перекрывающееся --> в <!--> и <!--->
      boundary.lastIndex = match.index + 2;
    } else if (token === "-->") state = "normal";
    else if (token === "<script" && state === "escaped") state = "double";
    else if (token === "</script") {
      if (state !== "double") return match.index;
      state = "escaped";
    }
  }
  return -1;
}

function htmlDocument(html: string) {
  const patches: { textContent: string }[] = [];
  const zones: { getAttribute(name: string): string | null; querySelector(selector: string): unknown }[] = [];
  const tags: RegExpMatchArray[] = [];
  const tagPattern = /<\/?[A-Za-z][^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*>/y;
  const text: string[] = [];
  let cursor = 0;
  let malformed = false;
  while (cursor < html.length) {
    const start = html.indexOf("<", cursor);
    if (start < 0) { text.push(html.slice(cursor)); break; }
    text.push(html.slice(cursor, start));
    if (html.startsWith("<!--", start)) {
      const abrupt = html.slice(start + 4, start + 6).match(/^(?:>|->)/);
      if (abrupt) { cursor = start + 4 + abrupt[0].length; continue; }
      const endPattern = /--!?>/g;
      endPattern.lastIndex = start + 4;
      const end = endPattern.exec(html);
      if (!end) { malformed = true; break; }
      cursor = endPattern.lastIndex;
      continue;
    }
    if (/^<[!?]/.test(html.slice(start, start + 2))) {
      const doctype = html.slice(start).match(/^<!doctype\s+html\s*>/i);
      if (!doctype) { malformed = true; break; }
      cursor = start + doctype[0].length;
      continue;
    }
    tagPattern.lastIndex = start;
    const tag = tagPattern.exec(html);
    if (!tag) {
      if (/^<\/?[a-z]/i.test(html.slice(start, start + 3))) { malformed = true; break; }
      text.push("<");
      cursor = start + 1;
      continue;
    }
    tags.push(tag);
    text.push(tag[0]);
    cursor = tagPattern.lastIndex;
    const name = tag[0].match(/^<([a-z][\w-]*)(?=[\t\n\f\r />])/i)?.[1].toLowerCase();
    if (!name || !["script", "style", "noframes", "iframe", "noembed", "xmp", "textarea", "title"].includes(name)) continue;
    // В HTML завершающий слеш не закрывает raw-text элемент, поэтому неоднозначность запрещена
    if (/\/\s*>$/.test(tag[0])) { malformed = true; break; }
    const end = rawTextEnd(html, cursor, name);
    if (end < 0) { malformed = true; break; }
    if (name === "noframes" && /\bdata-apiary=["']patch["']/i.test(tag[0])) patches.push({ textContent: html.slice(cursor, end) });
    cursor = end;
  }
  const attribute = (tag: string, name: string) => {
    const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"));
    return match ? unescapeAttribute(match[2]) : null;
  };
  for (let index = 0; index < tags.length; index++) {
    const tag = tags[index][0];
    if (attribute(tag, "data-zone-name") !== "productSnippet") continue;
    let href: string | null = null;
    const element = tag.match(/^<([a-z][\w-]*)/i)?.[1].toLowerCase();
    let depth = 1;
    for (let next = index + 1; next < tags.length; next++) {
      const child = tags[next][0];
      if (attribute(child, "data-zone-name") === "productSnippet") break;
      if (child.match(/^<\/?([a-z][\w-]*)/i)?.[1].toLowerCase() === element) {
        if (child.startsWith("</")) depth--;
        else if (!child.endsWith("/>")) depth++;
      }
      if (depth === 0) break;
      if (/^<a\b/i.test(child)) { href = attribute(child, "href"); break; }
    }
    zones.push({ getAttribute: name => attribute(tag, name), querySelector: () => href === null ? null : { getAttribute: () => href } });
  }
  return {
    dialogBlocked: malformed || httpDialogBlocked(tags),
    body: { innerText: text.join("") },
    querySelector(selector: string) {
      const found = tags.some(([tag]) => {
        if (selector.includes("passport.yandex")) return (/^<form\b/i.test(tag) && (attribute(tag, "action") ?? "").includes("passport.yandex")) || attribute(tag, "data-zone-name") === "login";
        return (/^<iframe\b/i.test(tag) && (attribute(tag, "src") ?? "").includes("captcha")) || (/^<form\b/i.test(tag) && (attribute(tag, "action") ?? "").includes("showcaptcha")) || /(?:^|\s)CheckboxCaptcha(?:\s|$)/.test(attribute(tag, "class") ?? "");
      });
      return found ? {} : null;
    },
    querySelectorAll(selector: string) {
      if (selector.startsWith("noframes")) return patches;
      if (selector === '[data-zone-name="productSnippet"]') return zones;
      return [];
    },
  };
}

export async function searchMarket(query: Query, page: number, io: ShoppingIO): Promise<Listing> {
  const checkedAt = new Date().toISOString();
  const base = listing({}, page, checkedAt);
  if (query.url || !query.text || ![1, 2].includes(page)) return { ...base, status: "blocked", reasons: ["invalid_request"] };
  const url = new URL("https://market.yandex.ru/search");
  url.searchParams.set("text", query.text);
  url.searchParams.set("page", String(page));
  if (!readAddress({ source: "yandex_market", operation: "search", url: url.href })) return { ...base, status: "blocked", reasons: ["invalid_request"] };
  const response = await io.readPublic({ source: "yandex_market", operation: "search", url: url.href });
  if (response.status !== "ok") return { ...base, status: response.status, reasons: [response.reason] };
  if (response.url !== url.href) return { ...base, status: "blocked", reasons: ["redirect"] };
  const document = htmlDocument(response.body);
  const payload = extract(document, url);
  if (payload.status !== "ok") return { ...base, status: "manual_check", reasons: [payload.status] };
  if (document.dialogBlocked) return { ...base, status: "manual_check", reasons: ["dialog"] };
  const parsed = listing(payload.data, page, response.checkedAt);
  if (parsed.status !== "unrecognized") return parsed;
  const request: PageRead<Listing> = { source: "yandex_market", operation: "search", url: url.href, extractor: MARKET_EXTRACTOR, decode: fields => listing(fields, page, new Date().toISOString()) };
  const result = await io.readPage(request);
  if (result.status === "ok") return result.data;
  if (result.status === "paused") return { ...base, status: "manual_check", paused: result.paused, reasons: [result.paused.reason] };
  if (result.status === "stopped") return { ...base, status: "manual_check", stopped: result, reasons: [result.reason] };
  return { ...base, status: result.status, reasons: [result.reason] };
}

export async function readMarketCard(ref: OfferRef, io: ShoppingIO): Promise<CardResult> {
  const url = ref.source === "yandex_market" && readAddress({ source: "yandex_market", operation: "card", url: ref.url });
  if (!url) return { status: "blocked", reason: "invalid_request" };
  const request: PageRead<CardResult> = {
    source: "yandex_market", operation: "card", url: url.href, extractor: MARKET_EXTRACTOR,
    decode(fields) {
      const offers = decodeOffers(fields, new Date().toISOString());
      if (offers.length !== 1) return { status: "unrecognized", reason: "missing_offer" };
      const offer = offers[0];
      const identities = [
        { productId: ref.productId, sku: ref.sku, sellerId: ref.sellerId, offerId: ref.offerId, variant: ref.variant },
        { productId: url.pathname.match(/\/(\d+)\/?$/)?.[1], sku: url.searchParams.get("sku"), sellerId: url.searchParams.get("uniqueId"), offerId: url.searchParams.get("wareId") },
        { offerId: url.searchParams.get("offerid") },
        { offerId: url.searchParams.get("do-waremd5") },
      ];
      if (identities.some(identity => Object.entries(identity).some(([key, value]) => value != null && value !== offer[key as keyof Offer]))) return { status: "unrecognized", reason: "offer_identity_mismatch" };
      if (offer.url !== url.href) {
        const arrival = new URL(offer.url);
        const aliases = ["wareId", "offerid", "do-waremd5"];
        const requestedOffer = aliases.map(key => url.searchParams.get(key)).find(value => value !== null) ?? ref.offerId;
        const sameRequested = [...url.searchParams].every(([key, value]) => aliases.includes(key) ? value === offer.offerId : arrival.searchParams.get(key) === value);
        const sameArrival = [...arrival.searchParams].every(([key, value]) => {
          if (aliases.includes(key) && value !== offer.offerId) return false;
          if (url.searchParams.has(key)) return true;
          return key === "nid" || ((key === "do-waremd5" || key === "wareId") && requestedOffer != null && value === requestedOffer);
        });
        if (arrival.origin !== url.origin || arrival.pathname !== url.pathname || !sameRequested || !sameArrival) return { status: "unrecognized", reason: "offer_identity_mismatch" };
      }
      // Канонизация прибытия не меняет ссылку выбранного пользователем оффера
      offer.url = url.href;
      for (const evidence of offer.evidence) evidence.url = url.href;
      return { status: "ok", offer };
    },
  };
  const result = await io.readPage(request);
  return result.status === "ok" ? result.data : result;
}
