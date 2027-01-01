import type { Offer, Registry, RegistryProof, ShoppingIO } from "./types.ts";
import { withVariantDetails } from "./verify.ts";

// Код страницы статичен, публичный ключ поступает только из ограниченного fragment
const usbExtractor = String.raw`async function () {
  if (location.origin !== "https://www.usb.org") throw new Error("origin_changed");
  function finish(data, status = "ok") {
    if (location.origin !== "https://www.usb.org") throw new Error("origin_changed");
    return { origin: location.origin, status, data };
  }
  if (document.querySelector('[role="dialog"], dialog[open]')) return finish(null, "dialog");
  if (document.querySelector('iframe[src*="captcha"], .g-recaptcha, #challenge-running')) return finish(null, "captcha");
  if (document.querySelector('input[type="password"]')) return finish(null, "login");
  const key = new URLSearchParams(location.hash.slice(1)).get("model") || "";
  const norm = value => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .+_/-]{0,79}$/u.test(key) || norm(key) !== key) return finish({ status: "unavailable", offers: [] });
  const text = value => {
    if (typeof value !== "string" && typeof value !== "number") return "";
    const raw = String(value);
    if (raw.length > 4000) return "";
    return new DOMParser().parseFromString(raw, "text/html").body.textContent.trim().replace(/\s+/g, " ").slice(0, 500);
  };
  function length(value) {
    const matches = [...value.matchAll(/\b(\d+(?:[.,]\d+)?)\s*(mm|cm|m)\b/gi)];
    const values = matches.map(match => Number(match[1].replace(",", ".")) * ({ mm: 1, cm: 10, m: 1000 })[match[2].toLowerCase()]);
    if (!values.length || values.some(value => value !== values[0])) return null;
    return values[0];
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let reader;
  try {
    const response = await fetch("https://www.usb.org/vtm-products/v1/all", { method: "GET", credentials: "omit", redirect: "error", signal: controller.signal });
    if (!response.ok || (response.url && response.url !== "https://www.usb.org/vtm-products/v1/all") || Number(response.headers.get("content-length")) > 8388608 || !response.body) return finish({ status: "unavailable", offers: [] });
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let body = "";
    let size = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 8388608) { await reader.cancel(); return finish({ status: "unavailable", offers: [] }); }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    const rows = JSON.parse(body);
    if (!Array.isArray(rows)) return finish({ status: "unavailable", offers: [] });
    const offers = [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const model = text(row.field_usb_model_part_number);
      if (norm(model) !== key) continue;
      const id = text(row.device_tid);
      if (!/^\d{1,20}$/.test(id) || !Number.isFinite(Date.parse(text(row.global_pass_date)))) return finish({ status: "unavailable", offers: [] });
      const info = text(row.name) + " " + text(row.device_marketing_info);
      const speed = text(row.speed).match(/\b(\d+(?:[.,]\d+)?)\s*(?:Gbps|Gbit\/s|Gb\/s)\b/i);
      const features = text(row.Device_Features);
      offers.push({ registry: "usb_if", url: "https://www.usb.org/single-product/" + id, resultId: id, searchKey: key, manufacturer: text(row.device_company_view_field) || null, model, article: model, lengthMm: length(info), usb4: /\bUSB\s*4(?:\.0)?\b/i.test(features) ? true : null, speedGbps: speed ? Number(speed[1].replace(",", ".")) : null });
      if (offers.length >= 40) return finish({ status: "unavailable", offers: [] });
    }
    return finish({ status: "ok", offers });
  } catch {
    return finish({ status: "unavailable", offers: [] });
  } finally {
    clearTimeout(timer);
    if (reader) await reader.cancel().catch(() => {});
  }
}`;

const thunderboltExtractor = String.raw`function () {
  if (location.origin !== "https://www.thunderbolttechnology.net") throw new Error("origin_changed");
  function finish(data, status = "ok") {
    if (location.origin !== "https://www.thunderbolttechnology.net") throw new Error("origin_changed");
    return { origin: location.origin, status, data };
  }
  if (document.querySelector('[role="dialog"], dialog[open]')) return finish(null, "dialog");
  if (document.querySelector('iframe[src*="captcha"], .g-recaptcha, #challenge-running')) return finish(null, "captcha");
  if (document.querySelector('input[type="password"]')) return finish(null, "login");
  const key = new URLSearchParams(location.hash.slice(1)).get("model") || "";
  const norm = value => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .+_/-]{0,79}$/u.test(key) || norm(key) !== key) return finish({ status: "unavailable", offers: [] });
  function hasModel(value) {
    const text = norm(value).replace(/\.{3}|…/g, " ");
    const index = text.indexOf(key);
    if (index < 0) return false;
    const before = text[index - 1] || " ";
    const after = text[index + key.length] || " ";
    return !/[\p{L}\p{N}_/+.-]/u.test(before) && !/[\p{L}\p{N}_/+.-]/u.test(after);
  }
  if (/^\/product\/[a-zA-Z0-9_-]+\/?$/.test(location.pathname)) {
    const title = document.querySelector("#content h1.pagetitle");
    const company = document.querySelector("#content .node .field-field-company .field-item");
    const category = document.querySelector("#content .node .tags .term-3");
    if (!title || !company || !category || category.textContent.trim() !== "Cable") return finish({ status: "unavailable", offers: [] });
    const paragraphs = [...document.querySelectorAll("#content .node p")].slice(0, 8).map(node => node.textContent.slice(0, 1000));
    const info = title.textContent.slice(0, 500) + " " + paragraphs.join(" ");
    // После известных обозначений остаётся именно модель, соседние модели неоднозначны
    const brand = norm(company.textContent.trim());
    const certifiedModel = norm(title.textContent.slice(0, 500)).split(brand).join(" ")
      .replace(/\b(?:usb\s*4(?:\.0)?|thunderbolt\s*[345]|active|passive|cables?)\b/g, " ")
      .replace(/\b\d+(?:[.,]\d+)?\s*(?:mm|cm|m|gbps|gbit\/s)\b/g, " ")
      .replace(/\s+/g, " ").trim();
    if (certifiedModel !== key) return finish({ status: "unavailable", offers: [] });
    const lengths = [...info.matchAll(/\b(\d+(?:[.,]\d+)?)\s*(mm|cm|m)\b/gi)].map(match => Number(match[1].replace(",", ".")) * ({ mm: 1, cm: 10, m: 1000 })[match[2].toLowerCase()]);
    const lengthMm = lengths.length && lengths.every(value => value === lengths[0]) ? lengths[0] : null;
    const speed = info.match(/\b(\d+(?:[.,]\d+)?)\s*(?:Gbps|Gbit\/s|Gb\/s)\b/i);
    return finish({ status: "ok", offers: [{ registry: "thunderbolt", url: "https://www.thunderbolttechnology.net" + location.pathname, resultId: location.pathname.split("/")[2], searchKey: key, manufacturer: company.textContent.trim().slice(0, 200) || null, model: certifiedModel, article: null, lengthMm, usb4: /\bUSB\s*4(?:\.0)?\b/i.test(info) ? true : null, speedGbps: speed ? Number(speed[1].replace(",", ".")) : null }] });
  }
  if (location.pathname !== "/products/certified-cables" || new URLSearchParams(location.search).get("tid") !== "3") return finish({ status: "unavailable", offers: [] });
  const rows = document.querySelectorAll(".view-content .views-row");
  if (!rows.length && !document.querySelector(".view-empty")) return finish({ status: "unavailable", offers: [] });
  const offers = [];
  for (const row of rows) {
    const link = row.querySelector(".views-field-title a");
    const company = row.querySelector(".views-field-field-company-nid");
    const category = row.querySelector(".views-field-tid");
    if (!link || !category || !/\bcables?\b/i.test(category.textContent) || !hasModel(link.textContent.slice(0, 500))) continue;
    const href = link.getAttribute("href");
    if (!/^\/product\/[a-zA-Z0-9_-]+\/?$/.test(href || "")) continue;
    offers.push({ registry: "thunderbolt", url: "https://www.thunderbolttechnology.net" + href, resultId: href.split("/")[2], searchKey: key, manufacturer: company ? company.textContent.trim().replace(/\*$/, "").trim().slice(0, 200) : null, model: key, article: null, lengthMm: null, usb4: null, speedGbps: null });
    if (offers.length >= 40) return finish({ status: "unavailable", offers: [] });
  }
  return finish({ status: "ok", offers });
}`;

const normalized = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
type Proof = Extract<RegistryProof, { registry: Registry }>;
function blank(registry: Registry, key: string): Proof {
  const url = registry === "usb_if" ? "https://www.usb.org/products" : "https://www.thunderbolttechnology.net/products/certified-cables?tid=3";
  return { status: "unavailable", registry, url, resultId: null, searchKey: key, manufacturer: null, model: null, article: null, lengthMm: null, usb4: null, speedGbps: null, evidence: [] };
}
function decode(fields: unknown, offer: Offer, registry: Registry, key: string): Proof {
  const fallback = blank(registry, key);
  if (!object(fields) || fields.status !== "ok" || !Array.isArray(fields.offers) || fields.offers.length > 40) return fallback;
  const candidates: Proof[] = [];
  for (const row of fields.offers) {
    if (!object(row) || row.registry !== registry || row.searchKey !== key || typeof row.model !== "string" || normalized(row.model) !== key || typeof row.url !== "string" || typeof row.resultId !== "string") continue;
    let url: URL;
    try { url = new URL(row.url); } catch { continue; }
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash || url.search) continue;
    if (registry === "usb_if" && (url.hostname !== "www.usb.org" || !/^\/single-product\/\d{1,20}$/.test(url.pathname) || url.pathname.split("/")[2] !== row.resultId)) continue;
    if (registry === "thunderbolt" && (url.hostname !== "www.thunderbolttechnology.net" || !/^\/product\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname) || url.pathname.split("/")[2] !== row.resultId)) continue;
    const text = (value: unknown) => typeof value === "string" && value.length <= 200 && !/[<>\x00-\x1f\x7f]/.test(value) ? value : null;
    const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
    const candidate: Proof = { ...fallback, status: "unavailable", url: url.href, resultId: row.resultId, model: row.model, manufacturer: text(row.manufacturer), article: text(row.article), lengthMm: number(row.lengthMm), speedGbps: number(row.speedGbps), usb4: typeof row.usb4 === "boolean" ? row.usb4 : null };
    if (!candidate.manufacturer || !offer.manufacturer || candidate.lengthMm === null || offer.variantDetails?.lengthMm == null) candidate.status = "unavailable";
    else if (normalized(candidate.manufacturer) !== normalized(offer.manufacturer) || candidate.lengthMm !== offer.variantDetails.lengthMm || (candidate.article && offer.article && normalized(candidate.article) !== normalized(offer.article))) candidate.status = "mismatch";
    else candidate.status = "confirmed";
    candidate.evidence = [{ field: "certification", value: `${registry}: ${row.resultId}; ${key}`, url: candidate.url, checkedAt: new Date().toISOString() }];
    candidates.push(candidate);
  }
  return candidates.find(candidate => candidate.status === "confirmed") ?? candidates[0] ?? { ...fallback, status: "not_found" };
}

export async function lookupCertification(offer: Offer, io: ShoppingIO, requested: Registry | "either" = "either"): Promise<RegistryProof> {
  offer = withVariantDetails(offer);
  const key = normalized(offer.model ?? "");
  const fallback = blank(requested === "thunderbolt" ? "thunderbolt" : "usb_if", key);
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .+_/-]{0,79}$/u.test(key)) return { ...fallback, searchKey: "" };
  const results: Proof[] = [];
  const registries: Registry[] = requested === "either" ? ["usb_if", "thunderbolt"] : [requested];
  for (const registry of registries) {
    const base = blank(registry, key);
    const candidates: Proof[] = [];
    let result = await io.readPage({ source: registry, operation: "certification", url: `${base.url}#model=${encodeURIComponent(key)}`, extractor: registry === "usb_if" ? usbExtractor : thunderboltExtractor, decode(fields) {
      if (registry === "usb_if") return decode(fields, offer, registry, key);
      if (!object(fields) || fields.status !== "ok" || !Array.isArray(fields.offers) || fields.offers.length > 40) return base;
      for (const row of fields.offers) {
        const candidate = decode({ status: "ok", offers: [row] }, offer, registry, key);
        if (!candidate.resultId || (candidate.manufacturer && offer.manufacturer && normalized(candidate.manufacturer) !== normalized(offer.manufacturer))) continue;
        if (!candidates.some(item => item.resultId === candidate.resultId)) candidates.push(candidate);
      }
      return { ...base, status: candidates.length ? "unavailable" : "not_found" };
    } });
    // Строка каталога не сертификат, читаем подходящие записи только этой страницы
    if (registry === "thunderbolt" && result.status === "ok") {
      const records: Proof[] = [];
      for (const candidate of candidates) {
        const record = await io.readPage({ source: registry, operation: "certification", url: `${candidate.url}#model=${encodeURIComponent(key)}`, extractor: thunderboltExtractor, decode(fields) {
          if (!object(fields) || !Array.isArray(fields.offers)) return base;
          return decode({ ...fields, offers: fields.offers.filter(row => object(row) && row.resultId === candidate.resultId && row.url === candidate.url) }, offer, registry, key);
        } });
        if (record.status === "paused") return { status: "paused", paused: record.paused };
        if (record.status === "stopped") return { status: "stopped", reason: record.reason, evidence: record.evidence };
        if (record.status === "ok") {
          if (record.data.status === "confirmed") return record.data;
          records.push(record.data);
        } else records.push(base);
      }
      result = { ...result, data: records.find(record => record.status === "mismatch") ?? records.find(record => record.status === "unavailable") ?? records[0] ?? result.data };
    }
    if (result.status === "paused") return { status: "paused", paused: result.paused };
    if (result.status === "stopped") return { status: "stopped", reason: result.reason, evidence: result.evidence };
    const proof = result.status === "ok" ? result.data : base;
    if (proof.status === "confirmed") return proof;
    results.push(proof);
  }
  return results.find(result => result.status === "mismatch") ?? results.find(result => result.status === "unavailable") ?? results[0];
}
