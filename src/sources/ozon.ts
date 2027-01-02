import { readAddress } from "../http.ts";
import type { CardResult, Evidence, Listing, Offer, OfferRef, Query, ShoppingIO } from "../types.ts";

// Один статический разбор Composer и отрисованных data-state, данные не становятся кодом
const extractor = String.raw`function () {
  if (location.origin !== "https://www.ozon.ru") return { origin: location.origin, status: "dialog", data: null };
  const origin = "https://www.ozon.ru";
  const finish = (status, data) => {
    if (location.origin !== "https://www.ozon.ru") return { origin: location.origin, status: "dialog", data: null };
    return { origin, status, data };
  };
  if (document.querySelector('[data-widget="captcha"], form[action*="captcha"], #captcha')) return finish("captcha", null);
  if (document.querySelector('form[action*="login"], [data-widget="login"]')) return finish("login", null);
  if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return finish("dialog", null);
  const obj = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const text = value => typeof value === "string" && value.length <= 1000 && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : null;
  const id = value => {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? value : null;
  };
  const money = value => {
    if (typeof value === "number") return Number.isFinite(value) && value > 0 && Number.isSafeInteger(Math.round(value * 100)) ? Math.round(value * 100) : null;
    if (typeof value !== "string") return null;
    const match = value.trim().match(/^(\d{1,3}(?:[ \u00a0\u2009\u202f]\d{3})+|\d+)(?:[,.](\d{1,2}))?\s*(?:₽|руб\.?)?$/);
    if (!match) return null;
    const amount = Number(match[1].replace(/[ \u00a0\u2009\u202f]/g, "")) * 100 + Number((match[2] || "").padEnd(2, "0"));
    return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
  };
  const connectorGender = value => {
    if (/^(?:штекер(?:\s*\(male\))?|male|plug)$/.test(value)) return "штекер";
    if (/^(?:(?:гнездо|розетка)(?:\s*\(female\))?|female|socket)$/.test(value)) return "гнездо";
    return null;
  };
  const cleanUrl = link => {
    if (typeof link !== "string" || /[\\\x00-\x20]/.test(link)) return null;
    try {
      const input = new URL(link, origin);
      if (input.origin !== origin || input.username || input.password || !/^\/product\/[A-Za-z0-9_-]*\d+\/$/.test(input.pathname)) return null;
      const result = new URL(input.pathname, origin);
      for (const key of ["seller", "oos_search"]) {
        const values = input.searchParams.getAll(key);
        if (values.length > 1) return null;
        if (values.length) {
          if (key === "seller" && !id(values[0])) return null;
          if (key === "oos_search" && values[0] !== "false") return null;
          result.searchParams.set(key, values[0]);
        }
      }
      return result.href;
    } catch { return null; }
  };
  const widgetSeller = (key, data) => {
    const explicit = id(data.seller?.sellerId);
    if (explicit) return explicit;
    if (!key.startsWith("webStickyProducts-") || id(data.sku) !== location.pathname.match(/(\d+)\/$/)?.[1]) return null;
    const link = data.seller?.link;
    if (typeof link !== "string" || /[\\\x00-\x20]/.test(link)) return null;
    try {
      const seller = new URL(link, origin);
      if (seller.origin !== origin || seller.username || seller.password || seller.search || seller.hash) return null;
      const slug = seller.pathname.match(/^\/seller\/([A-Za-z0-9][A-Za-z0-9_-]{0,79})\/$/)?.[1];
      return slug ? "ozon_slug_" + slug : null;
    } catch { return null; }
  };
  const widgets = [];
  const cardMode = location.pathname.startsWith("/product/");
  const groups = [];
  const cities = [];
  const cityName = value => typeof value === "string" && value.length <= 80 && /^[\p{L}\p{M}]+(?:[ -][\p{L}\p{M}]+)*$/u.test(value) && !/(?:^|\s)(?:ул|улица|проспект|переулок|шоссе|квартира|дом|адрес)(?:\s|$)/i.test(value) ? value : null;
  const collect = (value, depth) => {
    if (depth > 8 || !obj(value)) return;
    if (cardMode && depth > 0) return;
    const primarySkus = [];
    const group = [];
    if (obj(value.widgetStates)) for (const [key, raw] of Object.entries(value.widgetStates)) {
      let data = raw;
      if (typeof raw === "string") { try { data = JSON.parse(raw); } catch { continue; } }
      if (obj(data)) {
        group.push([key, data]);
        if (depth === 0 && /^(webProductHeading|webStickyProducts|webGallery)-/.test(key) && (Object.hasOwn(data, "sku") || Object.hasOwn(data, "productId"))) primarySkus.push(id(data.sku) || id(data.productId));
      }
    }
    if (cardMode) groups.push(group);
    else widgets.push(...group);
    if (primarySkus.length && primarySkus.every(sku => sku !== null && sku === location.pathname.match(/(\d+)\/$/)?.[1]) && obj(value.location) && obj(value.location.current) && Object.hasOwn(value.location.current, "city")) cities.push(cityName(value.location.current.city));
    for (const [key, nested] of Object.entries(value)) {
      if (key === "widgetStates") continue;
      if (obj(nested)) collect(nested, depth + 1);
    }
  };
  for (const node of document.querySelectorAll('script[type="application/json"]')) {
    try {
      const payload = JSON.parse(node.textContent || "");
      if (obj(payload)) {
        const error = obj(payload.error) ? payload.error.code || payload.error.type : payload.error;
        const states = [error, payload.status];
        if (states.some(value => typeof value === "string" && /^captcha(?:_required)?$/i.test(value))) return finish("captcha", null);
        if (states.some(value => typeof value === "string" && /^(login[_ ]required|unauthorized)$/i.test(value))) return finish("login", null);
        if (states.some(value => typeof value === "string" && /^(access[_ ]denied|forbidden|blocked)$/i.test(value))) return finish("ok", { status: "blocked", offers: [] });
      }
      collect(payload, 0);
    } catch {}
  }
  const rendered = [];
  for (const node of document.querySelectorAll("[data-state]")) {
    const key = (node.id || "").replace(/^state-/, "");
    if (!/^(tileGridDesktop|megaPaginator|webProductHeading|webStickyProducts|webGallery|webCurrentSeller|webSale|webPrice|webShortCharacteristics|webIconWithText)-/.test(key)) continue;
    try { const data = JSON.parse(node.getAttribute("data-state") || ""); if (obj(data)) rendered.push([key, data]); } catch {}
  }
  if (cardMode) {
    groups.push(rendered);
    for (const group of groups) {
      const anchors = group.filter(([key]) => /^(webProductHeading|webStickyProducts|webGallery|webSale)-/.test(key));
      if (!anchors.some(([, data]) => id(data.sku) || id(data.productId) || id(data.cellTrackingInfo?.product?.sku) || id(data.cellTrackingInfo?.product?.id))) {
        if (group !== rendered || !widgets.length) continue;
        const currentSellers = new Set(widgets.flatMap(([key, data]) => /^(webProductHeading|webStickyProducts|webCurrentSeller)-/.test(key) ? [widgetSeller(key, data), id(data.sellerCell?.sellerId)].filter(Boolean) : []));
        const currentSku = location.pathname.match(/(\d+)\/$/)?.[1];
        for (const [key, data] of group) {
          const seller = id(data.sellerId) || id(data.seller?.sellerId);
          if (id(data.sku) === currentSku && currentSellers.size === 1 && currentSellers.has(seller)) widgets.push([key, data]);
        }
        continue;
      }
      const skuValues = anchors.flatMap(([, data]) => [id(data.sku), id(data.productId), id(data.cellTrackingInfo?.product?.sku), id(data.cellTrackingInfo?.product?.id)]).filter(Boolean);
      const sellerValues = group.flatMap(([key, data]) => /^(webProductHeading|webStickyProducts|webCurrentSeller)-/.test(key) ? [widgetSeller(key, data), id(data.sellerCell?.sellerId)] : []).filter(Boolean);
      const sku = skuValues[0];
      const seller = sellerValues[0];
      for (const [key, data] of group) {
        if (!/^(webProductHeading|webStickyProducts|webGallery|webSale|webCurrentSeller)-/.test(key) && ((id(data.sku) && id(data.sku) !== sku) || (id(data.productId) && id(data.productId) !== sku) || (id(data.sellerId) && id(data.sellerId) !== seller) || (id(data.seller?.sellerId) && id(data.seller?.sellerId) !== seller))) continue;
        widgets.push([key, data]);
      }
    }
  } else widgets.push(...rendered);
  const base = (url, sku, title) => ({
    source: "ozon", url, title, productId: sku, sku, model: null, manufacturer: null, article: null, variant: null,
    sellerId: null, offerId: null, city: null, priceKopecks: null, conditionalPrice: null, feeKopecks: null,
    inStock: null, orderable: null, evidence: []
  });
  if (!cardMode) {
    const offers = [];
    const seen = new Set();
    let recognized = false;
    let hasItems = false;
    let hasNextPage = false;
    const current = new URL(location.href);
    const params = current.searchParams;
    const categoryFlags = { brand_was_predicted: "true", category_was_predicted: "true", deny_category_prediction: "true" };
    const servicePair = (!params.has("__rr") && !params.has("abt_att")) || (params.get("__rr") === "1" && params.get("abt_att") === "1");
    const categoryParamCount = params.has("__rr") ? 6 : 4;
    const canonicalSearch = current.pathname === "/search/" && params.size === (params.has("__rr") ? 3 : 2) && (!params.has("__rr") || params.get("__rr") === "1") && params.get("from_global") === "true" && params.has("text");
    const canonicalCategory = /^\/category\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/$/.test(current.pathname) && servicePair && params.size === categoryParamCount && params.has("text") && Object.entries(categoryFlags).every(([key, value]) => params.get(key) === value);
    const predictedCategory = /^\/category\/[A-Za-z0-9_-]+\/$/.test(current.pathname) && params.size === 3 && params.has("text") && params.get("category_was_predicted") === "true" && params.get("deny_category_prediction") === "true";
    const firstPage = params.get("page") === "1" || canonicalSearch || canonicalCategory || predictedCategory;
    let nextPage = null;
    if (firstPage) nextPage = "2";
    else if (params.get("page") === "2") nextPage = "3";
    for (const [key, data] of widgets) {
      if (key.startsWith("megaPaginator-") && typeof data.nextPage === "string") {
        try {
          const next = new URL(data.nextPage, origin);
          const keys = [...next.searchParams.keys()];
          hasNextPage = hasNextPage || (nextPage !== null && next.origin === origin && !next.username && !next.password && !next.hash && next.pathname === "/search/" && keys.length === 2 && keys.includes("text") && keys.includes("page") && next.searchParams.get("text") === current.searchParams.get("text") && next.searchParams.get("page") === nextPage);
        } catch {}
      }
      if (!key.startsWith("tileGridDesktop-") || !Array.isArray(data.items)) continue;
      recognized = true;
      hasItems = hasItems || data.items.length > 0;
      for (const item of data.items.slice(0, 100)) {
        if (!obj(item) || item.isAd === true || item.isSponsored === true) continue;
        const sku = id(item.sku) || id(item.id);
        const url = cleanUrl(obj(item.action) ? item.action.link : null);
        if (!sku || !url || url.match(/(\d+)\/(?:\?|$)/)?.[1] !== sku) continue;
        const offer = base(url, sku, "");
        offer.sellerId = id(item.sellerId) || new URL(url).searchParams.get("seller");
        for (const atom of Array.isArray(item.mainState) ? item.mainState : []) {
          if (!obj(atom)) continue;
          if (atom.type === "textAtom" && obj(atom.textAtom) && !offer.title) offer.title = text(atom.textAtom.text) || "";
          if (atom.type === "textDS" && obj(atom.textDS) && (atom.id === "name" || atom.textDS.testInfo?.automatizationId === "tile-name")) offer.title = text(atom.textDS.text) || offer.title;
          if (atom.type !== "priceV2" || !obj(atom.priceV2)) continue;
          const cardPrice = atom.priceV2.priceStyle?.styleType === "CARD_PRICE";
          for (const entry of Array.isArray(atom.priceV2.price) ? atom.priceV2.price : []) {
            if (!obj(entry) || ["ORIGINAL_PRICE", "INSTALLMENT_PRICE", "SPLIT_PRICE", "CREDIT_PRICE"].includes(entry.textStyle)) continue;
            const amount = money(entry.text);
            if (amount === null) continue;
            if (cardPrice || entry.textStyle === "CARD_PRICE") offer.conditionalPrice = { kopecks: amount, condition: "Ozon Карта" };
            else if (offer.priceKopecks === null) offer.priceKopecks = amount;
          }
        }
        if (!offer.title) continue;
        const offerKey = JSON.stringify([offer.url, offer.sku, offer.sellerId, offer.offerId, offer.variant]);
        if (seen.has(offerKey)) continue;
        seen.add(offerKey);
        offers.push(offer);
      }
    }
    return finish("ok", { status: recognized && (offers.length > 0 || !hasItems) ? "recognized" : "unrecognized", offers, hasNextPage });
  }
  const url = cleanUrl(location.href);
  if (!url) return finish("ok", { status: "unrecognized", offers: [] });
  const offer = base(url, null, "");
  const skus = new Set();
  const sellers = new Set();
  const fees = [];
  const values = new Map();
  const set = (field, value) => {
    const entries = values.get(field) || [];
    entries.push(value);
    values.set(field, entries);
  };
  for (const [key, data] of widgets) {
    if (/^(webProductHeading|webStickyProducts)-/.test(key)) {
      if (text(data.title)) set("title", text(data.title));
      const sku = id(data.sku) || id(data.productId);
      if (sku) skus.add(sku);
      const seller = widgetSeller(key, data);
      if (seller) sellers.add(seller);
    }
    if (key.startsWith("webGallery-")) {
      const sku = id(data.sku);
      if (sku) skus.add(sku);
    }
    if (key.startsWith("webSale-")) {
      const product = data.cellTrackingInfo?.product;
      if (obj(product)) { const sku = id(product.sku) || id(product.id); if (sku) skus.add(sku); }
      if (obj(data.offer)) {
        if (id(data.offer.offerId)) set("offerId", id(data.offer.offerId));
        if (typeof data.offer.isAvailable === "boolean") set("inStock", data.offer.isAvailable);
      }
    }
    if (key.startsWith("webCurrentSeller-") && obj(data.sellerCell)) { const seller = id(data.sellerCell.sellerId); if (seller) sellers.add(seller); }
    if (key.startsWith("webPrice-")) {
      set("priceKopecks", money(data.price));
      if (Object.hasOwn(data, "cardPrice")) {
        const amount = money(data.cardPrice);
        set("conditionalPrice", amount === null ? null : { kopecks: amount, condition: "Ozon Карта" });
      }
      if (typeof data.isAvailable === "boolean") set("inStock", data.isAvailable);
    }
    if (key.startsWith("webIconWithText-") && data.params?.mode === "customsDuty") {
      const amounts = [];
      for (const part of Array.isArray(data.textRs) ? data.textRs.slice(0, 10) : []) {
        const content = text(part?.content);
        if (!content || !content.includes("₽")) continue;
        amounts.push(/^0\s*₽$/.test(content) ? 0 : money(content));
      }
      fees.push(amounts.length === 1 ? amounts[0] : null);
    }
    if (key.startsWith("webShortCharacteristics-") && Array.isArray(data.characteristics)) {
      const splitConnectors = new Map();
      for (const characteristic of data.characteristics.slice(0, 30)) {
        if (!obj(characteristic)) continue;
        const names = { "Артикул производителя": "article", "Модель": "model", "Производитель": "manufacturer", "Бренд": "brand", "Длина": "variant", "Длина кабеля": "variant", "Скорость передачи данных": "speedGbps", "Тип разъема": "connectors", "Разъем 1": "connector1", "Разъем 2": "connector2", "Разъём 1": "connector1", "Разъём 2": "connector2", "Коннектор 1": "connector1", "Коннектор 2": "connector2", "Тип коннектора 1": "connector1", "Тип коннектора 2": "connector2", "Стандарт USB": "usb4" };
        const parts = characteristic.title?.textRs;
        const richLabel = Array.isArray(parts) && parts.length <= 10 && parts.every(part => text(part?.content) !== null) ? parts.map(part => part.content).join("") : null;
        const label = text(characteristic.name) || text(richLabel);
        const field = Object.hasOwn(names, label) ? names[label] : null;
        if (!label || label.length > 100 || !/^[\p{L}\p{N} ()/-]+$/u.test(label) || /адрес|телефон|почт|email|e-mail|аккаунт|профил|получател|покупател|фио|парол|токен|cookie|доставк|владелец|account|address|phone|token|password|recipient|customer|user|session|secret|authorization|имя|фамили|отчеств|логин|паспорт/iu.test(label) || !Array.isArray(characteristic.values)) continue;
        const values = characteristic.values.slice(0, 10).map(value => text(obj(value) ? value.text : value)).filter(Boolean);
        const value = values.join(", ");
        if (!value || value.length > 200 || /[@<>\x00-\x1f\x7f]|https?:|(?:улица|проспект|квартира)\s|\+\d[\d ()-]{8}/iu.test(value)) continue;
        if (["article", "model", "manufacturer", "variant"].includes(field)) set(field, value);
        if (/^(?:Коннектор|Тип коннектора) [12]$/.test(label)) {
          const parts = splitConnectors.get(field) || { types: [], genders: [] };
          const normalized = value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
          const complete = normalized.replace(/[()]/g, "").match(/^usb(?:\s*type)?[- ]?c\s+(штекер|гнездо|розетка|male|female|plug|socket)$/);
          if (complete) {
            parts.types.push(true);
            parts.genders.push(connectorGender(complete[1]));
          } else if (label.startsWith("Коннектор ")) parts.types.push(/^usb(?:\s*type)?[- ]?c$/.test(normalized));
          else parts.genders.push(connectorGender(normalized));
          splitConnectors.set(field, parts);
        } else if (field) offer.evidence.push({ field, value, url });
        offer.evidence.push({ field: label, value, url });
      }
      for (const [field, parts] of splitConnectors) {
        const gender = parts.genders[0];
        if (parts.types.length && parts.types.every(Boolean) && gender && parts.genders.every(value => value === gender)) offer.evidence.push({ field, value: "USB-C " + gender, url });
        else offer.evidence.push({ field: "variant_conflict", value: "connectors", url });
      }
    }
  }
  for (const [field, entries] of values) {
    offer[field] = entries.every(value => JSON.stringify(value) === JSON.stringify(entries[0])) ? entries[0] : null;
  }
  // Только отрисованный основной контроль, не рекомендации и не состояние корзины
  const controls = [];
  for (const node of document.querySelectorAll('[data-widget="webAddToCart"] button, [data-widget="webAddToCart"] [role="button"]')) {
    if (!node.getClientRects().length || node.closest('[hidden], [aria-hidden="true"], [inert]')) continue;
    let visible = true;
    for (let parent = node; parent; parent = parent.parentElement) {
      const style = window.getComputedStyle(parent);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") visible = false;
    }
    if (!visible || !/^(?:в\s+корзину|купить)(?:\s|$)/i.test((node.innerText || "").trim())) continue;
    controls.push(!node.closest(':disabled, [aria-disabled="true"]'));
  }
  if (controls.length) offer.orderable = controls.every(Boolean);
  if (cities.length && cities.every(value => value !== null && value === cities[0])) offer.city = cities[0];
  // Пошлина не доказывает полноту обязательных сборов
  if (fees.length && fees.every(value => value !== null && value === fees[0])) offer.evidence.push({ field: "customsDutyKopecks", value: String(fees[0]), url });
  if (skus.size > 1 || sellers.size > 1) return finish("ok", { status: "unrecognized", offers: [] });
  offer.sku = skus.size === 1 ? [...skus][0] : url.match(/(\d+)\/(?:\?|$)/)?.[1] || null;
  offer.productId = offer.sku;
  offer.sellerId = sellers.size === 1 ? [...sellers][0] : null;
  return finish("ok", { status: offer.title && offer.sku ? "recognized" : "unrecognized", offers: offer.title && offer.sku ? [offer] : [] });
}`;

type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue => value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): string | null => typeof value === "string" && value.length <= 1000 && !/[\x00-\x1f\x7f]/.test(value) ? value : null;
const identifier = (value: unknown): string | null => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? value : null;
const amount = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

function decodeOffers(fields: unknown, checkedAt: string): Offer[] {
  if (!object(fields) || !Array.isArray(fields.offers)) return [];
  const result: Offer[] = [];
  for (const value of fields.offers.slice(0, 100)) {
    if (!object(value) || typeof value.url !== "string" || !string(value.title) || !identifier(value.sku)) continue;
    const url = readAddress({ source: "ozon", operation: "card", url: value.url });
    if (!url) continue;
    const evidence: Evidence[] = [];
    if (Array.isArray(value.evidence)) for (const entry of value.evidence) {
      if (object(entry) && string(entry.field) && string(entry.value)) evidence.push({ field: entry.field as string, value: entry.value as string, url: url.href, checkedAt });
    }
    const price = amount(value.priceKopecks);
    const conditional = object(value.conditionalPrice) ? amount(value.conditionalPrice.kopecks) : null;
    const sku = identifier(value.sku);
    const sellerId = identifier(value.sellerId);
    for (const [field, item] of [["sku", sku], ["sellerId", sellerId], ["priceKopecks", price]] as const) {
      if (item !== null) evidence.push({ field, value: String(item), url: url.href, checkedAt });
    }
    for (const field of ["inStock", "orderable", "city"] as const) {
      const item = value[field];
      if (typeof item === "boolean" || (field === "city" && string(item))) evidence.push({ field, value: String(item), url: url.href, checkedAt });
    }
    result.push({
      source: "ozon", url: url.href, title: string(value.title)!, productId: sku, sku,
      model: string(value.model), manufacturer: string(value.manufacturer), article: string(value.article), variant: string(value.variant),
      sellerId, offerId: identifier(value.offerId), city: string(value.city), priceKopecks: price,
      conditionalPrice: conditional === null ? null : { kopecks: conditional, condition: "Ozon Карта" },
      feeKopecks: null, inStock: typeof value.inStock === "boolean" ? value.inStock : null,
      orderable: typeof value.orderable === "boolean" ? value.orderable : null, checkedAt, evidence,
    });
  }
  return result;
}

function listing(fields: unknown, page: number, checkedAt: string): Listing {
  const offers = decodeOffers(fields, checkedAt);
  let status: Listing["status"] = "unrecognized";
  if (object(fields) && fields.status === "recognized") status = offers.length ? "candidates" : "empty";
  if (object(fields) && fields.status === "blocked") return { source: "ozon", status: "blocked", offers: [], page, hasNextPage: false, checkedAt, reasons: ["challenge"], evidence: [] };
  return { source: "ozon", status, offers, page, hasNextPage: object(fields) && fields.hasNextPage === true, checkedAt, reasons: status === "unrecognized" ? ["unknown_composer"] : [], evidence: [] };
}

// Исполняется только доверенная константа, JSON передаётся как значение через document
const parsePublic = new Function("document", "location", `return (${extractor})()`) as (document: object, location: object) => unknown;

export async function searchOzon(query: Query, page: number, io: ShoppingIO): Promise<Listing> {
  const checkedAt = new Date().toISOString();
  const fail = (status: Listing["status"], reason: string): Listing => ({ source: "ozon", status, offers: [], page, hasNextPage: false, checkedAt, reasons: [reason], evidence: [] });
  if (!query.text?.trim() || query.text.length > 200 || ![1, 2].includes(page) || /[\x00-\x1f\x7f]/.test(query.text)) return fail("unrecognized", "invalid_query");
  const url = new URL("https://www.ozon.ru/search/");
  url.searchParams.set("text", query.text);
  url.searchParams.set("page", String(page));
  const composer = new URL("https://www.ozon.ru/api/composer-api.bx/page/json/v2");
  composer.searchParams.set("url", `${url.pathname}${url.search}`);
  const response = await io.readPublic({ source: "ozon", operation: "search", url: composer.href });
  const render = async (): Promise<Listing> => {
    const rendered = await io.readPage({ source: "ozon", operation: "search", url: url.href, extractor, decode: fields => listing(fields, page, new Date().toISOString()) });
    if (rendered.status === "ok") return rendered.data;
    if (rendered.status === "paused") return { ...fail("manual_check", rendered.paused.reason), paused: rendered.paused };
    if (rendered.status === "stopped") return { ...fail("manual_check", rendered.reason), stopped: { reason: rendered.reason, evidence: rendered.evidence } };
    return fail(rendered.status, rendered.reason);
  };
  if (response.status !== "ok") {
    if (response.status === "blocked" && response.reason === "composer_render_required") return render();
    return fail(response.status, response.reason);
  }
  if (response.url !== composer.href) return fail("blocked", "redirect");
  if (response.body.trimStart().startsWith("<")) {
    if (/<(?:title|h1)\b[^>]*>\s*captcha\s*<\//i.test(response.body) || /\b(?:id|data-widget)\s*=\s*["']captcha["']/i.test(response.body) || /<form\b[^>]*action\s*=\s*["'][^"']*captcha/i.test(response.body)) return fail("manual_check", "captcha");
    if (/<form\b[^>]*action\s*=\s*["'][^"']*login/i.test(response.body) || /\bdata-widget\s*=\s*["']login["']/i.test(response.body)) return fail("manual_check", "login");
    if (/<(?:title|h1)\b[^>]*>\s*(?:access denied|доступ ограничен)\s*<\//i.test(response.body)) return fail("blocked", "challenge");
  }
  const parsed = parsePublic({
    querySelector: () => null,
    querySelectorAll: (selector: string) => selector === 'script[type="application/json"]' ? [{ textContent: response.body }] : [],
  }, { origin: url.origin, href: url.href, pathname: url.pathname });
  if (object(parsed) && (parsed.status === "captcha" || parsed.status === "login")) return fail("manual_check", parsed.status);
  const initial = listing(object(parsed) ? parsed.data : null, page, response.checkedAt);
  if (initial.status !== "unrecognized") return initial;
  return render();
}

export async function readOzonCard(ref: OfferRef, io: ShoppingIO): Promise<CardResult> {
  const url = readAddress({ source: "ozon", operation: "card", url: ref.url });
  if (ref.source !== "ozon" || !url) return { status: "blocked", reason: "invalid_request" };
  const rendered = await io.readPage<CardResult>({
    source: "ozon", operation: "card", url: url.href, extractor,
    decode(fields) {
      if (object(fields) && fields.status === "blocked") return { status: "blocked", reason: "challenge" };
      const offer = decodeOffers(fields, new Date().toISOString())[0];
      if (!offer || !object(fields) || fields.status !== "recognized") return { status: "unrecognized", reason: "unknown_card" };
      const urlSku = url.pathname.match(/(\d+)\/$/)?.[1];
      if ([ref.sku, ref.productId, urlSku].some(expected => expected && offer.sku !== expected)) return { status: "unrecognized", reason: "sku_changed" };
      const urlSeller = url.searchParams.get("seller");
      if ([ref.sellerId, urlSeller].some(expected => expected && offer.sellerId !== expected)) return { status: "unrecognized", reason: "seller_changed" };
      if (ref.variant && offer.variant !== ref.variant) return { status: "unrecognized", reason: "variant_changed" };
      if (ref.offerId && offer.offerId !== ref.offerId) return { status: "unrecognized", reason: "offer_changed" };
      if (offer.url !== url.href) return { status: "unrecognized", reason: "url_changed" };
      return { status: "ok", offer };
    },
  });
  return rendered.status === "ok" ? rendered.data : rendered;
}
