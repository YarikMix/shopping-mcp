import type { Connector, Evidence, Offer, Query, RegistryProof, VerifiedOffer } from "./types.ts";
import { readAddress } from "./http.ts";
import { checkRequirement, checkSelection, classifyProduct, parseLengthMm } from "./selection.ts";

export function matchesListing(listing: Offer, card: Offer): boolean {
  // Обогащение допустимо только для той же ссылки, SKU и продавца
  for (const field of ["source", "url", "productId", "sku"] as const) if (!listing[field] || listing[field] !== card[field]) return false;
  if (listing.source !== "dns" && (!listing.sellerId || listing.sellerId !== card.sellerId)) return false;
  for (const field of ["model", "manufacturer", "article", "variant", "sellerId", "offerId"] as const) {
    if (listing[field] !== null && listing[field] !== card[field]) return false;
  }
  return true;
}

const normalized = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
function connector(value: string): Connector | null {
  const text = normalized(value).replace(/[()]/g, "");
  if (text === "usb_c_male" || text === "usb_c_female" || text === "other") return text;
  const match = text.match(/^usb(?:\s*type)?[- ]?c\s+(штекер|гнездо|розетка|male|female|plug|socket)$/);
  if (!match) return null;
  if (["штекер", "male", "plug"].includes(match[1])) return "usb_c_male";
  return "usb_c_female";
}

export function withVariantDetails(offer: Offer): Offer {
  const known = offer.variantDetails;
  const lengths: (number | null)[] = [];
  const speeds: (number | null)[] = [];
  const standards: (boolean | null)[] = [];
  const first: (Connector | null)[] = [];
  const second: (Connector | null)[] = [];
  if (known?.lengthMm != null) lengths.push(known.lengthMm);
  if (known?.speedGbps != null) speeds.push(known.speedGbps);
  if (known?.usb4 != null) standards.push(known.usb4);
  if (known?.connectors) { first.push(known.connectors[0]); second.push(known.connectors[1]); }
  const selected: Evidence[] = known ? [...known.evidence] : [];
  const inputs = new Set([...offer.evidence, ...(known?.evidence ?? [])]);
  for (const item of inputs) {
    if (item.url !== offer.url) continue;
    const field = normalized(item.field).replace(/ё/g, "е");
    const value = normalized(item.value);
    if (["length", "lengthmm", "длина", "длина кабеля", "variant"].includes(field)) {
      if (field === "lengthmm" && /^\d+(?:[.,]\d+)?$/.test(value)) lengths.push(Number(value.replace(",", ".")));
      else if (field === "variant") {
        const matches = [...value.matchAll(/(?:^|[\s,;:])(\d+(?:[.,]\d+)?\s*(?:mm|мм|cm|см|m|м))(?=$|[\s,;])/gu)];
        for (const match of matches) lengths.push(parseLengthMm(match[1]));
      } else lengths.push(parseLengthMm(value));
    } else if (["speedgbps", "скорость передачи данных", "скорость передачи", "пропускная способность"].includes(field)) {
      const speed = item.value.trim().match(/^(\d+(?:[.,]\d+)?)\s*(Gbps|Gbit\/s|Гбит\/с|гбит\/с|Mbps|Mbit\/s|Мбит\/с|мбит\/с)$/);
      if (speed) {
        let number = Number(speed[1].replace(",", "."));
        if (/^[MМм]/.test(speed[2])) number /= 1000;
        speeds.push(number);
      } else if (field === "speedgbps" && /^\d+(?:[.,]\d+)?$/.test(value)) speeds.push(Number(value.replace(",", ".")));
      else speeds.push(null);
    } else if (["usb4", "стандарт usb", "версия usb"].includes(field)) {
      if (/^(?:usb\s*)?4(?:\.0)?$/.test(value) || (field === "usb4" && value === "true")) standards.push(true);
      else if (/^(?:usb\s*)?[123](?:\.\d+)?(?:\s*gen\s*\d(?:x\d)?)?$/.test(value) || (field === "usb4" && value === "false")) standards.push(false);
      else standards.push(null);
    } else if (["разъем 1", "разъем1", "connector1"].includes(field)) first.push(connector(value));
    else if (["разъем 2", "разъем2", "connector2"].includes(field)) second.push(connector(value));
    else if (["connectors", "разъемы"].includes(field)) {
      let pair: unknown;
      if (value.startsWith("[")) {
        try { pair = JSON.parse(value); } catch { pair = null; }
      } else pair = value.split(/\s*(?:\/|,|;|→|—|->)\s*/);
      if (Array.isArray(pair) && pair.length === 2 && pair.every(part => typeof part === "string")) {
        first.push(connector(pair[0])); second.push(connector(pair[1]));
      } else { first.push(null); second.push(null); }
    } else if (field === "variant_conflict") {
      if (value === "lengthmm") lengths.push(null);
      if (value === "speedgbps") speeds.push(null);
      if (value === "usb4") standards.push(null);
      if (value === "connectors") { first.push(null); second.push(null); }
    } else continue;
    if (!selected.includes(item)) selected.push(item);
  }
  function agreed<T>(values: (T | null)[]): T | null {
    if (!values.length || values.some(value => value === null || value !== values[0])) return null;
    return values[0];
  }
  const lengthMm = agreed(lengths);
  const speedGbps = agreed(speeds);
  const usb4 = agreed(standards);
  const a = agreed(first);
  const b = agreed(second);
  // Конфликт сохраняется при повторной нормализации перед реестром и verify
  for (const [field, conflict] of [["lengthMm", lengths.length > 0 && lengthMm === null], ["speedGbps", speeds.length > 0 && speedGbps === null], ["usb4", standards.length > 0 && usb4 === null], ["connectors", (first.length > 0 || second.length > 0) && (a === null || b === null)]] as const) {
    if (conflict && !selected.some(item => item.field === "variant_conflict" && normalized(item.value) === normalized(field))) selected.push({ field: "variant_conflict", value: field, url: offer.url, checkedAt: offer.checkedAt });
  }
  return { ...offer, variantDetails: { lengthMm, speedGbps, usb4, connectors: a !== null && b !== null ? [a, b] : null, evidence: selected } };
}

function reproducible(proof: Extract<RegistryProof, { registry: unknown }>): boolean {
  const url = readAddress({ source: proof.registry, operation: "certification", url: proof.url });
  if (!url || url.hash) return false;
  if (proof.registry === "usb_if") {
    if (/^\/single-product\/\d+\/?$/.test(url.pathname)) return proof.resultId === url.pathname.split("/")[2];
    return url.pathname === "/products" && !!proof.resultId && !!proof.searchKey && normalized(url.searchParams.get("search") ?? "") === normalized(proof.searchKey);
  }
  return /^\/product\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname) && proof.resultId === url.pathname.split("/")[2];
}

export function verify(query: Query, listing: Offer, card: Offer, proof: RegistryProof | null): VerifiedOffer {
  card = withVariantDetails(card);
  const reasons: string[] = [];
  let rejected = false;
  const unknown = (field: string) => { reasons.push(`Не подтверждено: ${field}`); };
  const mismatch = (field: string) => { rejected = true; reasons.push(`Не подходит: ${field}`); };
  if (query.selection) {
    const selected = checkSelection(query.selection, card);
    if (selected === "mismatch") mismatch("модель или тип товара");
    else if (selected === "unknown") unknown("модель или тип товара");
  }
  for (const field of ["source", "url", "productId", "sku", "sellerId", "offerId", "variant", "article", "model", "manufacturer"] as const) {
    if (listing[field] !== null && listing[field] !== card[field]) unknown(`изменилась идентичность ${field}`);
  }
  if (!card.city) unknown("город");
  else if (normalized(card.city) !== normalized(query.city)) mismatch("город");
  for (const field of ["inStock", "orderable"] as const) {
    if (card[field] === null) unknown(field);
    else if (!card[field]) mismatch(field);
  }
  for (const requirement of query.requirements) {
    const checked = checkRequirement(requirement, card);
    if (checked.unknown) unknown(requirement.field);
    if (checked.mismatch) mismatch(requirement.field);
  }
  const requested = query.variantRequirements;
  if (requested) {
    const details = card.variantDetails;
    if (requested.lengthMm) {
      const value = details?.lengthMm ?? null;
      if (value === null) unknown("длина");
      else if (value < requested.lengthMm.min || value > requested.lengthMm.max) mismatch("длина");
    }
    if (requested.speedGbps !== undefined) {
      if (details?.speedGbps == null) unknown("скорость");
      else if (details.speedGbps < requested.speedGbps) mismatch("скорость");
    }
    if (requested.usb4 !== undefined) {
      if (details?.usb4 == null) unknown("USB4");
      else if (details.usb4 !== requested.usb4) mismatch("USB4");
    }
    if (requested.connectors) {
      if (!details?.connectors) unknown("разъёмы");
      else if (!requested.connectors.every((value, index) => details.connectors![index] === value)) mismatch("разъёмы");
    }
    if (requested.certification) {
      if (!proof || !("registry" in proof)) unknown("сертификация");
      else if (requested.certification !== "either" && requested.certification !== proof.registry) unknown("нужен другой реестр сертификации");
      else if (proof.status === "mismatch") mismatch("сертификат: точный вариант");
      else if (proof.status !== "confirmed") unknown("сертификация");
      else {
        if (!reproducible(proof)) unknown("ссылка на точную запись сертификата");
        for (const field of ["manufacturer", "model"] as const) {
          if (!card[field] || !proof[field]) unknown(`сертификат: ${field}`);
          else if (normalized(card[field]) !== normalized(proof[field])) mismatch(`сертификат: ${field}`);
        }
        if (card.article && proof.article && normalized(card.article) !== normalized(proof.article)) mismatch("сертификат: артикул");
        if (requested.speedGbps !== undefined && proof.speedGbps !== null && proof.speedGbps < requested.speedGbps) mismatch("сертификат: скорость");
        if (requested.usb4 !== undefined && proof.usb4 !== null && proof.usb4 !== requested.usb4) mismatch("сертификат: USB4");
        const cardLength = card.variantDetails?.lengthMm ?? null;
        if (cardLength !== null || requested.lengthMm) {
          if (cardLength === null || proof.lengthMm === null) unknown("сертификат: длина");
          else if (cardLength !== proof.lengthMm) mismatch("сертификат: длина");
        }
      }
    }
  }
  let status: VerifiedOffer["status"] = "confirmed";
  if (rejected) status = "rejected";
  else if (reasons.length) status = "insufficient_data";
  return { offer: card, status, reasons, proof, priceChanged: listing.priceKopecks !== card.priceKopecks };
}

export function verifyProduct(query: Query, listing: Offer, card: Offer, proof: RegistryProof | null): VerifiedOffer {
  if (!query.alternatives) return verify(query, listing, card, proof);
  card = withVariantDetails({
    ...card,
    evidence: card.evidence.filter(item => item.url === card.url && !!item.checkedAt),
    ...(card.variantDetails ? { variantDetails: { ...card.variantDetails, evidence: card.variantDetails.evidence.filter(item => item.url === card.url && !!item.checkedAt) } } : {}),
  });
  const match = classifyProduct(query, card);
  const policy = query.alternatives;
  const proven = match.kind === "exact" || match.kind === "pack" || match.kind === "brand";
  let checkedQuery = query;
  if (proven) {
    // Классификация уже доказала количество и свойства самого товара, код остаётся строгим
    let selection: Query["selection"];
    if (policy.kind === "coded") {
      const model = match.kind === "brand" ? policy.replacementModel! : query.selection!.models[0];
      selection = { kind: "product", models: [model] };
    }
    checkedQuery = {
      ...query,
      url: undefined,
      text: query.text!,
      selection,
      requirements: query.requirements.filter(item => !policy.pack || normalized(item.field) !== normalized(policy.pack.field)),
    };
    card = { ...card, evidence: [...card.evidence, ...match.evidence] };
  }
  const result = verify(checkedQuery, listing, card, proof);
  const changedIdentity = (["source", "url", "productId", "sku", "model", "manufacturer", "article", "variant", "sellerId", "offerId"] as const)
    .some(field => listing[field] !== null && card[field] !== null && listing[field] !== card[field]);
  if (changedIdentity) {
    result.status = "rejected";
    result.reasons.push("Не подходит: изменилась идентичность предложения");
  } else if (!matchesListing(listing, card)) {
    if (result.status === "confirmed") result.status = "insufficient_data";
    result.reasons.push("Не подтверждено: полная идентичность предложения");
  }
  if (!proven) {
    if (match.kind === "excluded") result.status = "rejected";
    else if (result.status === "confirmed") result.status = "insufficient_data";
    result.reasons.push("Не подтверждено: допустимый товар по данным карточки");
    return result;
  }
  if (match.quantity) result.quantity = match.quantity;
  if (match.kind === "pack" || match.kind === "brand") {
    result.alternative = { kind: match.kind, requested: match.requested, actual: match.actual, evidence: match.evidence };
  }
  return result;
}
