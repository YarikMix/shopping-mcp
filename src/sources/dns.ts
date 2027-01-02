import { readAddress } from "../http.ts";
import { checkSelection, classifyProduct } from "../selection.ts";
import type { CardResult, DnsDetails, Evidence, Listing, Offer, OfferRef, Query, ShoppingIO } from "../types.ts";

// Общая статическая проверка встраивается без данных страницы или пользователя
const challengeCheck = String.raw`
  const hasChallenge = () => {
    const visible = element => {
      try {
        if (element.closest('script, style, template')) return false;
        for (let node = element; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          // visibility наследуется, но потомок может явно восстановить видимость
          if (node === element && (style.visibility === "hidden" || style.visibility === "collapse")) return false;
          if (style.display === "none" || Number.parseFloat(style.opacity) === 0 || style.contentVisibility === "hidden") return false;
          if (typeof style.display !== "string" || (node === element && typeof style.visibility !== "string") || typeof style.opacity !== "string") return true;
        }
        for (const rect of element.getClientRects()) if (rect.width > 0 && rect.height > 0) return true;
        return false;
      } catch { return true; }
    };
    for (const marker of document.querySelectorAll('[id*="qrator"], [class*="qrator"], iframe[src*="qrator"], iframe[src*="captcha"], [id*="captcha"], [class*="captcha"], [name*="captcha"], [data-sitekey], [class*="turnstile"], [id*="turnstile"]')) {
      if (visible(marker)) return true;
      // У обёртки display:contents нет собственного бокса, но проверка может быть видна внутри
      for (const child of marker.querySelectorAll('*')) if (visible(child)) return true;
    }
    return false;
  };
`;

// Селекторы и семантика полей сверены с публичными DNS-коннекторами
// Поиск и карточка читают DOM, дополнительные сведения используют только ограниченные запросы чтения
const extractor = String.raw`() => {
  if (location.origin !== "https://www.dns-shop.ru") return { origin: location.origin, status: "origin_changed" };
  const finish = (status, data) => {
    if (location.origin !== "https://www.dns-shop.ru") return { origin: location.origin, status: "origin_changed" };
    return { origin: location.origin, status, data };
  };
  ${challengeCheck}
  if (hasChallenge()) return finish("captcha", {});
  if (document.querySelector('form[action*="login"], form[action*="auth"]')) return finish("login", {});
  if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return finish("dialog", {});
  const excluded = 'aside, .catalog-product, [class*="recommend"], [class*="accessor"], [class*="analog"], [class*="similar"], [class*="carousel"], [class*="slider"]';
  const clean = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  const text = node => {
    if (!node) return "";
    if (node.nodeType === 3) return node.textContent || "";
    if (node.matches('script, style, .product-buy__prev, .product-buy__sub, .product-buy__hint, .catalog-product__short-specs')) return "";
    return Array.from(node.childNodes).map(text).join(" ");
  };
  const first = (root, selector) => Array.from(root.querySelectorAll(selector)).find(node => !node.closest(excluded)) || null;
  const cityNode = document.querySelector('[data-city-name]');
  const headerCity = document.querySelector('.header-top-menu__city-selector [class*="city-select__text_"]');
  const city = clean(cityNode && cityNode.getAttribute("data-city-name")) || clean(text(headerCity)) || null;
  const cityId = cityNode ? cityNode.getAttribute("data-city-id") : null;
  const safeUrl = href => {
    try {
      const url = new URL(href, "https://www.dns-shop.ru");
      if (url.origin !== "https://www.dns-shop.ru" || url.username || url.password || url.search || url.hash || !/^\/product\/(?:[a-fA-F0-9]{16}|[a-fA-F0-9-]{8,64}\/[a-zA-Z0-9_-]+)\/$/.test(url.pathname)) return null;
      return url.href;
    } catch { return null; }
  };
  const data = { status: "unrecognized", offers: [], hasNextPage: false, city, cityId };
  const address = new URL(location.href);
  if (address.pathname === "/search/" || (/^\/catalog\/[a-fA-F0-9-]{8,64}\/[a-zA-Z0-9_-]+\/$/.test(address.pathname) && address.searchParams.has("q"))) {
    for (const marker of document.querySelectorAll('h1.title, [data-role="items-count"], [data-role="items-filtered-count"]')) {
      if (marker.closest(excluded)) continue;
      const value = clean(marker.textContent);
      const empty = marker.matches('[data-role="items-filtered-count"]') ? /^0$/.test(value) : /ничего (?:не найдено|нет)|товары не найдены/i.test(value);
      if (empty) {
        data.status = "empty";
        return finish("ok", data);
      }
    }
    const root = first(document, '.catalog-products');
    if (!root) return finish("ok", data);
    for (const tile of root.querySelectorAll('.catalog-product')) {
      if (tile.parentElement && tile.parentElement.closest(excluded)) continue;
      const link = tile.querySelector('a.catalog-product__name');
      const url = link && safeUrl(link.getAttribute("href"));
      const title = clean(text(link));
      if (!url || !title) continue;
      data.offers.push({ url, title, productId: new URL(url).pathname.split("/")[2], guid: tile.getAttribute("data-product"), sku: tile.getAttribute("data-code"), city, priceKopecks: clean(text(tile.querySelector('.product-buy__price'))) });
      if (data.offers.length >= 48) break;
    }
    if (data.offers.length) data.status = "candidates";
    const next = first(document, 'a.pagination-widget__page-link_next');
    if (next) {
      try {
        const url = new URL(next.getAttribute("href"), location.href);
        const current = new URL(location.href);
        const page = Number(current.searchParams.get("p") || "1");
        data.hasNextPage = url.origin === "https://www.dns-shop.ru" && url.pathname === "/search/" && url.searchParams.get("q") === current.searchParams.get("q") && Number(url.searchParams.get("p")) === page + 1 && page < 2;
      } catch {}
    }
    return finish("ok", data);
  }
  const root = first(document, '[data-product-card]');
  const title = root && clean(text(first(root, 'h1.product-card-top__title')));
  if (!root || !title) return finish("ok", data);
  const guid = root.getAttribute("data-product-card");
  const code = clean(text(first(root, '.product-card-top__code'))).match(/\b\d{4,9}\b/);
  const url = safeUrl(location.href);
  if (!url || !guid) return finish("ok", data);
  const buy = first(root, '.product-card-top__buy') || root;
  const priceText = clean(text(first(buy, '.product-buy__price')));
  const amount = value => {
    const match = String(value ?? "").trim().match(/^(\d{1,3}(?:[ \u00a0\u202f]\d{3})*|\d+)(?:[,.](\d{1,2}))?\s*(?:₽|руб\.?)?$/);
    if (!match) return null;
    const result = Number(match[1].replace(/\s/g, "")) * 100 + Number((match[2] || "").padEnd(2, "0"));
    return Number.isSafeInteger(result) && result > 0 ? result : null;
  };
  let product = null;
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    if (script.closest(excluded) || script.textContent.length > 262144) continue;
    let candidate;
    try { candidate = JSON.parse(script.textContent); } catch { continue; }
    if (!candidate || candidate["@type"] !== "Product") continue;
    const offerUrl = candidate.offers && candidate.offers.url;
    if (safeUrl(offerUrl) !== url && safeUrl(candidate.url) !== url && script.closest('[data-product-card]') !== root) continue;
    if (product || safeUrl(offerUrl) !== url || (candidate.url != null && safeUrl(candidate.url) !== url) || clean(candidate.name) !== title || !/^\d{4,9}$/.test(String(candidate.sku)) || (code && String(candidate.sku) !== code[0])) return finish("ok", data);
    const offer = candidate.offers;
    if (offer.priceCurrency !== "RUB" || amount(offer.price) === null || (priceText && amount(priceText) !== amount(offer.price))) return finish("ok", data);
    product = candidate;
  }
  const sku = code ? code[0] : product && String(product.sku);
  if (!sku) return finish("ok", data);
  const properties = Object.create(null);
  const evidence = [];
  for (const row of root.querySelectorAll('.product-characteristics__spec')) {
    if (row.closest(excluded)) continue;
    const field = clean(text(row.querySelector('.product-characteristics__spec-title')));
    const value = clean(text(row.querySelector('.product-characteristics__spec-value')));
    if (field && value && field.length <= 200 && value.length <= 2000) {
      properties[field] = value;
      evidence.push({ field, value, url });
      if (evidence.length >= 100) break;
    }
  }
  const stock = clean(text(first(root, '.product-card-top__avails .order-avail-wrap_main') || first(root, '.available')));
  let inStock = null;
  let orderable = null;
  if (/нет в наличии|под заказ|закончился|распродан|недоступен|снят с продаж/i.test(stock)) inStock = false;
  else if (/в наличии/i.test(stock)) inStock = true;
  if (product && product.offers.availability != null) {
    const availability = product.offers.availability;
    let structuredStock = null;
    if (availability === "https://schema.org/InStock") structuredStock = true;
    else if (["https://schema.org/OutOfStock", "https://schema.org/PreOrder", "https://schema.org/Discontinued", "https://schema.org/SoldOut"].includes(availability)) structuredStock = false;
    if (structuredStock !== null && inStock !== null && structuredStock !== inStock) return finish("ok", data);
    if (inStock === null) inStock = structuredStock;
  }
  const buttons = Array.from(buy.querySelectorAll('button.buy-btn')).filter(node => !node.closest(excluded) && /^(?:купить|в корзину|заказать)$/i.test(clean(text(node))));
  const active = button => {
    if (button.matches(':disabled') || button.closest('[inert], [aria-disabled="true"], [hidden], [aria-hidden="true"]')) return false;
    if (!Array.from(button.getClientRects()).some(rect => rect.width > 0 && rect.height > 0)) return false;
    for (let node = button; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0" || style.pointerEvents === "none" || style.contentVisibility === "hidden") return false;
    }
    return true;
  };
  if (buttons.length) orderable = buttons.some(active);
  if (/недоступен|снят с продаж|нельзя заказать/i.test(stock)) orderable = false;
  if (inStock !== null) evidence.push({ field: "inStock", value: String(inStock), url });
  if (orderable !== null) evidence.push({ field: "orderable", value: String(orderable), url });
  const brand = product && product.brand;
  const manufacturer = clean(typeof brand === "string" ? brand : brand && brand.name) || null;
  if ((brand != null && !manufacturer) || (manufacturer && properties["Производитель"] && manufacturer !== properties["Производитель"])) return finish("ok", data);
  const offer = { url, title, productId: new URL(url).pathname.split("/")[2], sku, guid, city,
    article: properties["Артикул производителя"] || null, model: properties["Модель"] || null, manufacturer: properties["Производитель"] || manufacturer,
    variant: properties["Вариант"] || null, priceKopecks: priceText || (product && String(product.offers.price)) || "", inStock, orderable, evidence };
  Object.assign(data, { status: "ok", offer, productId: offer.productId, guid, article: offer.article });
  return finish("ok", data);
}`;

// Отдельный статический скрипт: POST разрешены только при явном запросе dns_details
const detailsExtractor = String.raw`async () => {
  if (location.origin !== "https://www.dns-shop.ru") return { origin: location.origin, status: "origin_changed" };
  const finish = (status, data) => {
    if (location.origin !== "https://www.dns-shop.ru") return { origin: location.origin, status: "origin_changed" };
    return { origin: location.origin, status, data };
  };
  ${challengeCheck}
  const state = () => {
    if (location.origin !== "https://www.dns-shop.ru") return "origin_changed";
    if (hasChallenge()) return "captcha";
    if (document.querySelector('form[action*="login"], form[action*="auth"]')) return "login";
    if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return "dialog";
    return "ok";
  };
  const initial = state();
  if (initial !== "ok") return finish(initial, {});
  const excluded = 'aside, .catalog-product, [class*="recommend"], [class*="accessor"], [class*="analog"], [class*="similar"], [class*="carousel"], [class*="slider"]';
  const first = (root, selector) => Array.from(root.querySelectorAll(selector)).find(node => !node.closest(excluded)) || null;
  const clean = node => (node && node.textContent || "").replace(/\s+/g, " ").trim();
  const root = first(document, '[data-product-card]');
  const title = root && clean(first(root, 'h1.product-card-top__title'));
  const code = root && clean(first(root, '.product-card-top__code')).match(/\b\d{4,9}\b/);
  const guid = root && root.getAttribute("data-product-card");
  const guidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const address = new URL(location.href);
  if (!root || !title || !code || !guidPattern.test(guid || "") || address.search || address.hash || !/^\/product\/(?:[a-fA-F0-9]{16}|[a-fA-F0-9-]{8,64}\/[a-zA-Z0-9_-]+)\/$/.test(address.pathname)) return finish("ok", { status: "unrecognized" });
  const productId = address.pathname.split("/")[2];
  const shortId = guid.slice(0, 8) + guid.slice(9, 13) + guid.slice(-5, -1);
  if ((productId.length === 16 ? shortId : guid).toLowerCase() !== productId.toLowerCase()) return finish("ok", { status: "unrecognized" });
  const cityNode = document.querySelector('[data-city-name]');
  const city = cityNode && cityNode.getAttribute("data-city-name") || null;
  const cityId = cityNode && cityNode.getAttribute("data-city-id") || null;
  let article = null;
  let variant = null;
  for (const row of root.querySelectorAll('.product-characteristics__spec')) {
    if (row.closest(excluded)) continue;
    const name = clean(row.querySelector('.product-characteristics__spec-title'));
    const value = clean(row.querySelector('.product-characteristics__spec-value'));
    if (name === "Артикул производителя") article = value || null;
    if (name === "Вариант") variant = value || null;
  }
  const data = { status: "ok", productId, guid, city, cityId, article,
    offer: { url: address.href, title, productId, guid, sku: code[0], city, article, variant, priceKopecks: "" },
    stores: [], storesComplete: false, weeklyPrices: null, reasons: [] };
  if (!city || !guidPattern.test(cityId || "")) {
    data.reasons.push("details_context_unavailable");
    return finish("ok", data);
  }
  const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
  const selectStores = block => {
    if (!block || !Array.isArray(block.shops) || !block.avail || !Array.isArray(block.avail.products)) return false;
    const product = block.avail.products.find(p => p && p.productId === guid);
    if (!product || !Array.isArray(product.branches) || block.shops.some(s => !s || s.cityId !== cityId)) return false;
    const stores = [];
    for (const shop of block.shops.slice(0, 100)) {
      if (typeof shop.id !== "string" || typeof shop.title !== "string") continue;
      const branch = product.branches.find(b => b && b.branchId === shop.id);
      if (!branch) continue;
      let displayCount = null;
      if (Array.isArray(shop.showcases)) {
        const counts = shop.showcases.filter(s => s && s.productId === guid).map(s => count(s.count));
        if (counts.length && counts.every(v => v !== null)) displayCount = counts.reduce((a, b) => a + b, 0);
      }
      let onOrder = null;
      if (branch.when === "-" || branch.when === "now") onOrder = false;
      else if (typeof branch.when === "string" && branch.when) onOrder = true;
      stores.push({ storeId: shop.id, name: shop.title, maxCount: count(branch.maxCount), maxCountWithWrapped: count(branch.maxCountWithWrapped), displayCount, onOrder });
    }
    data.stores = stores;
    return true;
  };
  const selectHistory = block => {
    if (!block || !block.data || !Array.isArray(block.data.groups)) return false;
    const points = [];
    for (const group of block.data.groups) for (const point of group && Array.isArray(group.points) ? group.points : []) {
      if (!point || typeof point.label !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(String(point.priceNum))) continue;
      const price = Math.round(Number(point.priceNum) * 100);
      if (Number.isSafeInteger(price) && price > 0) points.push({ week: point.label, averageKopecks: price });
      if (points.length >= 104) break;
    }
    data.weeklyPrices = points.slice(0, 104);
    return true;
  };
  let haveStores = false;
  let haveHistory = false;
  for (const script of root.querySelectorAll('script[type="application/json"]')) {
    if (script.closest(excluded) || script.textContent.length > 262144) continue;
    let block;
    try { block = JSON.parse(script.textContent); } catch { continue; }
    if (!block || block.productId !== guid || block.cityId !== cityId) continue;
    if (!haveStores) haveStores = selectStores(block);
    if (!haveHistory) haveHistory = selectHistory(block);
  }
  if (haveStores && haveHistory) return finish("ok", data);
  const config = window.baseHeaderConfig && window.baseHeaderConfig.config;
  if (!config || config.cityGuid !== cityId || config.siteId !== "8c2e120b-8732-48a7-8178-0e04d47962d8") {
    data.reasons.push("details_context_unavailable");
    return finish("ok", data);
  }
  const contextUnchanged = () => location.href === address.href && first(document, '[data-product-card]') === root && root.getAttribute("data-product-card") === guid && document.querySelector('[data-city-name]') === cityNode && cityNode.getAttribute("data-city-id") === cityId && cityNode.getAttribute("data-city-name") === city && window.baseHeaderConfig.config === config && config.cityGuid === cityId && config.siteId === "8c2e120b-8732-48a7-8178-0e04d47962d8";
  const lookup = async (endpoint, body, headers) => {
    const before = state();
    if (before !== "ok") return { status: before };
    if (!contextUnchanged()) return { status: "dialog" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    let reader;
    try {
      const response = await fetch(endpoint, { method: "POST", credentials: "same-origin", redirect: "manual", body, headers, signal: controller.signal });
      const after = state();
      if (after !== "ok") { await response.body?.cancel(); return { status: after }; }
      if (!contextUnchanged()) { await response.body?.cancel(); return { status: "dialog" }; }
      if (response.redirected || response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400) || (response.url && response.url !== endpoint)) { await response.body?.cancel(); return { error: "details_redirect" }; }
      const limit = 1024 * 1024;
      if (Number(response.headers.get("content-length")) > limit) { await response.body?.cancel(); return { error: "details_too_large" }; }
      reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let text = "";
      let size = 0;
      if (reader) while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > limit) { await reader.cancel(); return { error: "details_too_large" }; }
        text += decoder.decode(part.value, { stream: true });
      }
      text += decoder.decode();
      const finalState = state();
      if (finalState !== "ok") return { status: finalState };
      if (!contextUnchanged()) return { status: "dialog" };
      if (/^\s*</.test(text)) {
        if (/qrator|captcha/i.test(text)) return { status: "captcha" };
        if (/<form[^>]+action=["'][^"']*(?:login|auth)/i.test(text)) return { status: "login" };
      }
      if (!response.ok) return { error: "details_denied" };
      let block;
      try { block = JSON.parse(text); } catch { return { error: "details_unrecognized" }; }
      if (!block || typeof block !== "object" || Array.isArray(block)) return { error: "details_unrecognized" };
      if ((block.productId != null && block.productId !== guid) || (block.cityId != null && block.cityId !== cityId) || (block.data && block.data.productId != null && block.data.productId !== guid) || (block.data && block.data.cityId != null && block.data.cityId !== cityId)) return { error: "details_identity_mismatch" };
      return { block };
    } catch { return { error: "details_request_failed" }; }
    finally { clearTimeout(timer); reader?.releaseLock(); }
  };
  if (!haveStores) {
    const response = await lookup("https://www.dns-shop.ru/pickup/v1/shops-avail-by-partition", JSON.stringify({ siteId: config.siteId, cityId, products: [{ id: guid, count: 1 }], limit: 100, offset: 0, dl: false }), { "Content-Type": "application/json" });
    if (response.status) return finish(response.status, {});
    if (response.error) { data.reasons.push(response.error); return finish("ok", data); }
    if (!selectStores(response.block)) { data.reasons.push("details_identity_mismatch"); return finish("ok", data); }
  }
  if (!haveHistory) {
    const body = new FormData();
    body.set("productId", guid);
    const response = await lookup("https://www.dns-shop.ru/catalog/product/get-product-price-history/", body);
    if (response.status) return finish(response.status, {});
    if (response.error) { data.reasons.push(response.error); return finish("ok", data); }
    if (response.block.result !== true || !selectHistory(response.block)) data.reasons.push("history_unavailable");
  }
  return finish("ok", data);
}`;

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields => value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): string | null => typeof value === "string" && value.length > 0 && value.length <= 2000 ? value : null;
const integer = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
const boolean = (value: unknown): boolean | null => typeof value === "boolean" ? value : null;
function money(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{1,3}(?:[ \u00a0\u202f]\d{3})*|\d+)(?:[,.](\d{1,2}))?\s*(?:₽|руб\.?)?$/);
  if (!match) return null;
  const amount = Number(match[1].replace(/\s/g, "")) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}
function evidence(fields: unknown, url: string, checkedAt: string): Evidence[] {
  if (!Array.isArray(fields)) return [];
  return fields.filter(object).filter(item => string(item.field) && string(item.value)).map(item => ({ field: item.field as string, value: item.value as string, url, checkedAt }));
}
function guidMatchesProduct(guid: unknown, productId: string): boolean {
  if (typeof guid !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(guid)) return false;
  if (productId.length !== 16) return productId.toLowerCase() === guid.toLowerCase();
  const shortId = guid.slice(0, 8) + guid.slice(9, 13) + guid.slice(-5, -1);
  return shortId.toLowerCase() === productId.toLowerCase();
}
function offerFrom(fields: unknown, checkedAt: string): Offer | null {
  if (!object(fields) || !string(fields.url) || !string(fields.title)) return null;
  const url = readAddress({ source: "dns", operation: "card", url: fields.url as string });
  if (!url) return null;
  const productId = url.pathname.split("/")[2];
  if (fields.productId !== productId || (fields.guid != null && !guidMatchesProduct(fields.guid, productId))) return null;
  if (fields.sku != null && (typeof fields.sku !== "string" || !/^\d{4,9}$/.test(fields.sku))) return null;
  const priceKopecks = money(fields.priceKopecks);
  const offer: Offer = { source: "dns", url: url.href, title: fields.title as string, productId, sku: string(fields.sku),
    model: string(fields.model), manufacturer: string(fields.manufacturer), article: string(fields.article), variant: string(fields.variant),
    sellerId: null, offerId: null, city: string(fields.city), priceKopecks, conditionalPrice: null, feeKopecks: null,
    inStock: boolean(fields.inStock), orderable: boolean(fields.orderable), checkedAt, evidence: evidence(fields.evidence, url.href, checkedAt) };
  if (priceKopecks !== null) offer.evidence.push({ field: "priceKopecks", value: String(priceKopecks), url: url.href, checkedAt });
  if (offer.city) offer.evidence.push({ field: "city", value: offer.city, url: url.href, checkedAt });
  return offer;
}
function identityMatches(fields: Fields, offer: Offer, ref: OfferRef): boolean {
  const guid = string(fields.guid);
  const urlId = new URL(ref.url).pathname.split("/")[2];
  if (offer.url !== ref.url || offer.productId !== urlId || !guidMatchesProduct(guid, urlId)) return false;
  for (const [expected, actual] of [[ref.guid, guid], [ref.productId, offer.productId], [ref.sku, offer.sku], [ref.article, offer.article], [ref.cityId, fields.cityId], [ref.variant, offer.variant], [ref.sellerId, offer.sellerId], [ref.offerId, offer.offerId]]) {
    if (expected != null && expected !== actual) return false;
  }
  return true;
}

export async function searchDns(query: Query, page: number, io: ShoppingIO): Promise<Listing> {
  const checkedAt = new Date().toISOString();
  const base: Listing = { source: "dns", status: "unrecognized", offers: [], page, hasNextPage: false, checkedAt, reasons: [], evidence: [] };
  if (![1, 2].includes(page) || !query.text) return { ...base, reasons: ["invalid_search"] };
  const url = new URL("https://www.dns-shop.ru/search/");
  url.searchParams.set("q", query.text); url.searchParams.set("p", String(page));
  if (!readAddress({ source: "dns", operation: "search", url: url.href })) return { ...base, reasons: ["invalid_search"] };
  let exactModel: string | undefined;
  if (page === 1) {
    if (query.alternatives) {
      if (query.text === query.alternatives.exactText && query.selection?.models.length === 1) exactModel = query.selection.models[0];
    } else exactModel = query.selection?.models.find(model => model === query.text);
  }
  let openedCard: Offer | undefined;
  // Транспорт связывает q и slug с полным запросом, декодер проверяет исходное обозначение
  const result = await io.readPage<Listing>({ source: "dns", operation: "search", url: url.href, exactModel: exactModel ? query.text : undefined, extractor, decode(fields) {
    if (!object(fields)) return { ...base, reasons: ["layout_unknown"] };
    if (fields.status === "ok") {
      const offer = offerFrom(fields.offer, checkedAt);
      if (!exactModel || !offer?.sku || fields.productId !== offer.productId || !identityMatches(fields, offer, { source: "dns", url: offer.url, city: query.city })) return { ...base, reasons: ["identity_mismatch"] };
      const descriptive = query.alternatives?.kind === "descriptive";
      const matches = descriptive ? classifyProduct(query, offer).kind === "exact" : checkSelection({ kind: query.selection!.kind, models: [exactModel] }, offer) === "match";
      if (!matches) return { ...base, reasons: ["identity_mismatch"] };
      if (offer.city !== query.city) return { ...base, status: "manual_check", reasons: ["city_mismatch"] };
      openedCard = offer;
      return { ...base, status: "candidates", offers: [offer] };
    }
    if (fields.status === "empty") return { ...base, status: "empty" };
    const offers = Array.isArray(fields.offers) ? fields.offers.map(item => offerFrom(item, checkedAt)).filter((item): item is Offer => item !== null) : [];
    if (fields.status !== "candidates" || !offers.length) return { ...base, reasons: ["layout_unknown"] };
    const matchedCity = offers.every(offer => offer.city === query.city);
    return { ...base, offers, status: matchedCity ? "candidates" : "manual_check", hasNextPage: page < 2 && fields.hasNextPage === true, reasons: matchedCity ? [] : ["city_mismatch"] };
  } });
  if (result.status === "ok") {
    const arrivedCard = result.url && readAddress({ source: "dns", operation: "card", url: result.url });
    if (openedCard) {
      if (!arrivedCard || arrivedCard.href !== openedCard.url) return { ...base, reasons: ["identity_mismatch"] };
      return { ...result.data, openedCard: result.data.offers[0] };
    }
    if (arrivedCard && result.data.status !== "manual_check") return { ...base, reasons: result.data.reasons.length ? result.data.reasons : ["identity_mismatch"] };
    return result.data;
  }
  if (result.status === "paused") return { ...base, status: "blocked", paused: result.paused, reasons: [result.paused.reason] };
  if (result.status === "stopped") return { ...base, status: "blocked", stopped: { reason: result.reason, evidence: result.evidence }, reasons: [result.reason] };
  return { ...base, status: result.status, reasons: [result.reason] };
}

export async function readDnsCard(ref: OfferRef, io: ShoppingIO): Promise<CardResult> {
  if (ref.source !== "dns" || !readAddress({ source: "dns", operation: "card", url: ref.url })) return { status: "blocked", reason: "invalid_request" };
  const checkedAt = new Date().toISOString();
  const result = await io.readPage<CardResult>({ source: "dns", operation: "card", url: ref.url, extractor, decode(fields) {
    if (!object(fields) || fields.status !== "ok") return { status: "unrecognized", reason: "layout_unknown" };
    const offer = offerFrom(fields.offer, checkedAt);
    if (!offer || !identityMatches(fields, offer, ref)) return { status: "unrecognized", reason: "identity_mismatch" };
    if (offer.city !== ref.city) { offer.inStock = null; offer.orderable = null; }
    return { status: "ok", offer };
  } });
  return result.status === "ok" ? result.data : result;
}

export async function readDnsDetails(ref: OfferRef, io: ShoppingIO): Promise<DnsDetails> {
  if (ref.source !== "dns" || !readAddress({ source: "dns", operation: "dns_details", url: ref.url })) return { status: "blocked", reason: "invalid_request" };
  const checkedAt = new Date().toISOString();
  const result = await io.readPage<DnsDetails>({ source: "dns", operation: "dns_details", url: ref.url, extractor: detailsExtractor, decode(fields) {
    if (!object(fields) || fields.status !== "ok") return { status: "unrecognized", reason: "layout_unknown" };
    const offer = offerFrom(fields.offer, checkedAt);
    if (!offer || !identityMatches(fields, offer, ref)) return { status: "unrecognized", reason: "identity_mismatch" };
    const stores: Extract<DnsDetails, { status: "ok" }>["stores"] = [];
    if (offer.city === ref.city && Array.isArray(fields.stores)) for (const item of fields.stores) {
      if (!object(item) || !string(item.storeId) || !string(item.name)) continue;
      if (ref.storeId && item.storeId !== ref.storeId) continue;
      stores.push({ storeId: item.storeId as string, name: item.name as string, maxCount: integer(item.maxCount), maxCountWithWrapped: integer(item.maxCountWithWrapped), displayCount: integer(item.displayCount), onOrder: boolean(item.onOrder) });
    }
    let weeklyPrices: { week: string; averageKopecks: number }[] | null = null;
    if (Array.isArray(fields.weeklyPrices)) {
      const points = fields.weeklyPrices.filter(object).filter(item => string(item.week) && integer(item.averageKopecks) !== null && (item.averageKopecks as number) > 0);
      if (points.length) weeklyPrices = points.map(item => ({ week: item.week as string, averageKopecks: item.averageKopecks as number }));
    }
    const reasons = ["stores_partial"];
    if (Array.isArray(fields.reasons)) for (const reason of fields.reasons) {
      if (["details_context_unavailable", "details_denied", "details_redirect", "details_too_large", "details_identity_mismatch", "details_request_failed", "details_unrecognized"].includes(String(reason))) reasons.push(String(reason));
    }
    if (!stores.length) reasons.push("stock_unavailable");
    if (!weeklyPrices) reasons.push("history_unavailable");
    if (offer.city !== ref.city) reasons.push("city_mismatch");
    if (stores.length) offer.evidence.push({ field: "stores", value: `Доступно магазинов: ${stores.length}, охват частичный`, url: offer.url, checkedAt });
    if (weeklyPrices) offer.evidence.push({ field: "weeklyPrices", value: `Недельные средние: ${weeklyPrices.length}, не текущая цена`, url: offer.url, checkedAt });
    return { status: "ok", productId: offer.productId!, guid: string(fields.guid), article: offer.article, city: offer.city, cityId: string(fields.cityId), stores, storesComplete: false, weeklyPrices, evidence: offer.evidence, reasons };
  } });
  return result.status === "ok" ? result.data : result;
}
