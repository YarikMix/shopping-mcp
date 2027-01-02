import type { Connector, Evidence, Offer, ProductMatch, Query, Selection } from "./types.ts";

function normalized(value: string): string {
  return value.normalize("NFKC").toLowerCase().trim().replace(/[‐‑–—]/g, "-").replace(/\s+/g, " ");
}

function designationKey(value: string): string {
  return value.replace(/(?<=\p{L})[ -]+(?=\d)|(?<=\d)[ -]+(?=\p{L})/gu, "");
}

export function validSelection(value: unknown): value is Selection {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 2 || !Object.hasOwn(record, "kind") || !Object.hasOwn(record, "models")) return false;
  if (record.kind !== "product" && record.kind !== "accessory") return false;
  if (!Array.isArray(record.models) || record.models.length > 2) return false;
  const seen = new Set<string>();
  for (const model of record.models) {
    if (typeof model !== "string" || model.length > 200 || /[\p{Cc}\p{Cf}]/u.test(model)) return false;
    const key = designationKey(normalized(model));
    if (!/[\p{L}\p{N}]/u.test(key) || /(?:https?:|www\.|\b[a-z]+:|[<>"`{}\\=|])/iu.test(key) || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

export function parseLengthMm(value: string): number | null {
  const match = value.normalize("NFKC").trim().toLowerCase().match(/^(\d+(?:[.,]\d+)?)\s*(mm|мм|cm|см|m|м)$/);
  if (!match) return null;
  const scale: Record<string, number> = { mm: 1, "мм": 1, cm: 10, "см": 10, m: 1000, "м": 1000 };
  const result = Number(match[1].replace(",", ".")) * scale[match[2]];
  return Number.isFinite(result) ? result : null;
}

export function checkRequirement(requirement: Query["requirements"][number], offer: Offer): { unknown: boolean; mismatch: boolean } {
  const normalize = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const field = normalize(requirement.field);
  const values: string[] = [];
  for (const item of offer.evidence) if (normalize(item.field) === field) values.push(item.value);
  for (const item of offer.variantDetails?.evidence ?? []) if (normalize(item.field) === field) values.push(item.value);
  const identity: Record<string, string | null> = { model: offer.model, manufacturer: offer.manufacturer, article: offer.article, sku: offer.sku, variant: offer.variant, city: offer.city };
  if (Object.hasOwn(identity, field) && identity[field] !== null) values.push(identity[field]!);
  if (!values.length) return { unknown: true, mismatch: false };
  const wantedLength = ["length", "длина"].includes(field) ? parseLengthMm(requirement.value) : null;
  let unknown = false;
  let mismatch = false;
  for (const value of values) {
    if (wantedLength === null) {
      if (normalize(value) !== normalize(requirement.value)) mismatch = true;
    } else {
      const length = parseLengthMm(value);
      if (length === null) unknown = true;
      else if (length !== wantedLength) mismatch = true;
    }
  }
  return { unknown, mismatch };
}

function contains(text: string, model: string): boolean {
  const key = designationKey(model);
  const words = text.split(/,?\s+|,$/u);
  // Разделители кода сравниваются только внутри целого фрагмента, не склеивая соседние слова
  for (let start = 0; start < words.length; start++) {
    let fragment = "";
    for (let end = start; end < words.length; end++) {
      if (end > start) fragment += " ";
      fragment += words[end];
      if (fragment.length > key.length * 2) break;
      if (designationKey(fragment) === key) return true;
    }
  }
  return false;
}

const compatibilityMarker = /(?:^|[\s,]+)(?:для|for|compatible with|совместим\S* с)\s+/u;
// Для проверки конфликта назначение не скрывает серию, а явная совместимость и обозначение сразу после «для» скрывают
const codeCompatibilityMarker = /(?:^|[\s,]+)(?:compatible with|совместим\S* с|(?:для|for)(?=\s+(?:[a-z][a-z-]*\s+)?[a-z]+[ -]*\d))\s+/u;
const measurementValue = /^\d+(?:[.,]\d+)?\s*(?:вт|w|(?:кило)?ватт(?:а|ов)?|(?:kilo)?watts?|кг|kg|г|g|(?:кило)?грамм(?:а|ов)?|(?:kilo)?grams?|мм|mm|см|cm|м|m|мл|ml|л|l)(?=$|[^\p{L}\p{N}])/u;

function modelCodes(text: string, requested?: string): string[] {
  const codes: string[] = [];
  const designation = requested?.match(/^(.+)\s(\p{L}+)[ -]*\d+[\p{L}\p{N}]*$/u);
  const family = designation?.[2];
  for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}./_-]*/gu)) {
    const token = match[0];
    // Полные единицы исключаются до сборки серии, односимвольный суффикс модели проверяется в контексте ниже
    if (/^\d/u.test(token) && !/^\d+[a-z]$/u.test(token) && measurementValue.test(text.slice(match.index))) continue;
    if (designation && /^\d+[a-z]?$/u.test(token)) {
      const before = text.slice(0, match.index);
      const context = /(?:^|[\s,])([a-z]+)[ -]+$/u.exec(before);
      const prefix = context ? before.slice(0, context.index) : "";
      // Числовой индекс не требует соседства серии с брендом, единица с суффиксом остаётся измерением вне известной семьи
      const index = /^\d+$/u.test(token) || context?.[1] === family || prefix === designation[1] || prefix.endsWith(` ${designation[1]}`);
      if (context && index) {
        codes.push(`${context[1]} ${token}`);
        continue;
      }
    }
    if (!/\p{L}/u.test(token) || !/\d/u.test(token)) continue;
    // Слитный индекс с латинским суффиксом после семейства не принимается за единицу измерения
    const inFamily = family !== undefined && /^\d+[a-z]$/u.test(token) && text.slice(0, match.index).match(/(?:^|\s)(\p{L}+)[ -]+$/u)?.[1] === family;
    if (!inFamily && /^(?:usb\d(?:\.\d+)?|\d+(?:[.,]\d+)?(?:вт|w|мм|mm|см|cm|м|m|кг|kg|г|g|мл|ml|л|l|gbps))$/u.test(token)) continue;
    codes.push(token);
  }
  return codes;
}

function isReplacementAccessory(title: string, models: readonly string[] = []): boolean {
  // Начальное полное обозначение не превращает следующую за ним запчасть в целое изделие
  for (const model of models) {
    const key = designationKey(normalized(model));
    for (const boundary of title.matchAll(/[\s,]+/gu)) {
      if (designationKey(title.slice(0, boundary.index)) === key) {
        title = title.slice(boundary.index + boundary[0].length);
        break;
      }
    }
  }
  const noun = /^(?:(?:сменн\S*|запасн\S*|replacement|для замены|for replacement)\s+)*(?:лезви\S*|нож\S*|муфт\S*|основани\S*|чаш\S*|крышк\S*|запчаст\S*|насадк\S*|blade\S*|coupling\S*|replacement part\S*|(?:кольц\S*|уплотнител\S*)\s+(?:основани\S*|чаш\S*|крышк\S*|блендер\S*|миксер\S*|комбайн\S*))(?=$|[\s,])/u;
  if (!noun.test(title)) return false;
  if (!/^(?:нож\S*|чаш\S*)(?=$|\s)/u.test(title)) return true;
  const compatibility = compatibilityMarker.exec(title);
  return compatibility !== null && modelCodes(title.slice(compatibility.index + compatibility[0].length)).length > 0;
}

export function checkSelection(selection: Selection, offer: Offer): "match" | "mismatch" | "unknown" {
  const title = normalized(offer.title);
  // Принадлежность определяется по самому товару, а не по перечислению совместимости
  const own = title.split(compatibilityMarker)[0];
  const codeTitle = title.split(codeCompatibilityMarker)[0];
  if (selection.kind === "product" && isReplacementAccessory(title, selection.models)) return "mismatch";
  if (!own) return "unknown";
  if (!selection.models.length) return "match";
  let uncertain = false;
  for (const requested of selection.models) {
    const model = normalized(requested);
    const titleMatches = contains(own, model);
    // У детали или уже названной собственной модели хвост «для ...» не задаёт другой собственный код
    const codes = modelCodes(selection.kind === "accessory" || titleMatches ? own : codeTitle, model);
    const maker = offer.manufacturer ? normalized(offer.manufacturer) : null;
    const structured = offer.model ? normalized(offer.model) : null;
    const structuredMatches = structured !== null && (designationKey(structured) === designationKey(model) || (maker !== null && designationKey(`${maker} ${structured}`) === designationKey(model)));
    if (maker !== null && !model.startsWith(`${maker} `)) continue;
    if (structured !== null && !structuredMatches && !contains(model, structured)) continue;
    // Любой собственный соседний код конфликтует с полями, независимо от названного бренда
    if (codes.some(code => !contains(model, code))) continue;
    if (titleMatches || structuredMatches) {
      if (/(?:\s(?:или|or)\s|\s\/\s)/u.test(own)) { uncertain = true; continue; }
      if (!titleMatches && codes.length && (maker === null || !contains(own, maker))) { uncertain = true; continue; }
      return "match";
    }
    uncertain = true;
  }
  return uncertain ? "unknown" : "mismatch";
}

function hasModelEvidence(selection: Selection, offer: Offer): boolean {
  const own = normalized(offer.title).split(compatibilityMarker)[0];
  const maker = normalized(offer.manufacturer ?? "");
  const structured = normalized(offer.model ?? "");
  for (const requested of selection.models) {
    const model = normalized(requested);
    if (maker && contains(model, maker)) return true;
    if (structured && contains(model, structured)) return true;
    if (contains(own, model.split(" ")[0]) || modelCodes(model, model).some(code => contains(own, code))) return true;
  }
  return false;
}

function titleLength(title: string): { min: number; max: number } | null {
  const text = title.normalize("NFKC").toLowerCase().replace(/(\d\s*)(миллиметр(?:а|ов)?|сантиметр(?:а|ов)?|метр(?:а|ов)?)(?=$|[^\p{L}\p{N}])/gu, (_, amount: string, unit: string) => {
    if (unit.startsWith("милли")) return `${amount}мм`;
    if (unit.startsWith("санти")) return `${amount}см`;
    return `${amount}м`;
  });
  const range = /(?:^|[^\p{L}\p{N}.,])(\d+(?:[.,]\d+)?)\s*(mm|мм|cm|см|m|м)?\s*[-–—]\s*(\d+(?:[.,]\d+)?)\s*(mm|мм|cm|см|m|м)(?=$|[^\p{L}\p{N}])/u.exec(text);
  const remaining = range ? text.slice(0, range.index) + " " + text.slice(range.index + range[0].length) : text;
  const values = [...remaining.matchAll(/(?:^|[^\p{L}\p{N}.,])(\d+(?:[.,]\d+)?\s*(?:mm|мм|cm|см|m|м))(?=$|[^\p{L}\p{N}])/gu)].map(match => parseLengthMm(match[1]));
  if (range) {
    if (values.length) return null;
    const first = parseLengthMm(`${range[1]} ${range[2] ?? range[4]}`);
    const second = parseLengthMm(`${range[3]} ${range[4]}`);
    if (first === null || second === null) return null;
    return { min: Math.min(first, second), max: Math.max(first, second) };
  }
  if (!values.length || values[0] === null || values.some(value => value !== values[0])) return null;
  return { min: values[0], max: values[0] };
}

type TitleConnector = Connector | "usb_c";
function titleConnectors(title: string): [TitleConnector, TitleConnector] | null {
  const own = title.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ").split(compatibilityMarker)[0];
  if (/(?:^|\s)(?:или|or)(?=$|\s)/u.test(own)) return null;
  // Косая черта единицы скорости не разделяет концы кабеля
  const parts = own.replace(/(?<=\p{L})\/(?=[sс](?=$|[^\p{L}\p{N}]))/gu, "").split(/\s+-\s+|(?<=\))\s*-\s*|\s*(?:->|[→↔–—/])\s*|\s+(?:to|на)\s+/u);
  if (parts.length !== 2) return null;
  const connectors: TitleConnector[] = [];
  for (const part of parts) {
    let type: string | undefined;
    let male = /(?:^|[^\p{L}\p{N}])(?:штекер|male|plug)(?=$|[^\p{L}\p{N}])/u.test(part);
    let female = /(?:^|[^\p{L}\p{N}])(?:гнездо|розетка|female|socket)(?=$|[^\p{L}\p{N}])/u.test(part);
    for (const match of part.matchAll(/(?:^|[^\p{L}\p{N}])(?:usb[ -]*(?:type[ -]*)?|type[ -]*)([abc])(?=$|[^\p{L}\p{N}])((?:\s*\(\s*[mf]\s*\))*)/gu)) {
      if (type !== undefined && type !== match[1]) return null;
      type = match[1];
      if (match[2].includes("m")) male = true;
      if (match[2].includes("f")) female = true;
    }
    if (type === undefined) return null;
    if (male && female) return null;
    if (type !== "c") connectors.push("other");
    else if (male) connectors.push("usb_c_male");
    else if (female) connectors.push("usb_c_female");
    else connectors.push("usb_c");
  }
  return [connectors[0], connectors[1]];
}

function titleUsb(title: string): { speedGbps: number | null; usb4: boolean | null } {
  const text = normalized(title).split(/(?:^|[\s,]+)(?:для|for|compatible(?: with)?|совместим\S*)\s+/u)[0];
  const hints: { speedGbps: number | null; usb4: boolean | null } = { speedGbps: null, usb4: null };
  if (/(?:^|\s)(?:или|or)(?=$|\s)/u.test(text)) return hints;
  let version: string | undefined;
  for (const match of text.matchAll(/(?:^|[^\p{L}\p{N}])usb\s*([1-4](?:\.\d+)?(?:\s*[/\-]\s*(?:usb\s*)?[1-4](?:\.\d+)?)?)(?=$|[^\p{L}\p{N}]|gen)/gu)) {
    // Перечень совместимых поколений не обозначает выбранный стандарт и его скорость
    if (/[/-]/u.test(match[1]) || (version !== undefined && version !== match[1])) return hints;
    version = match[1];
  }
  if (version !== undefined) hints.usb4 = version.startsWith("4");
  let speed: number | undefined;
  for (const match of text.matchAll(/(?:^|[^\p{L}\p{N}.,])((?:\d+(?:[.,]\d+)?\s*[/\-]\s*)?\d+(?:[.,]\d+)?)\s*(gbps|gbit\/s|гбит\/с|mbps|mbit\/s|мбит\/с)(?=$|[^\p{L}\p{N}])/gu)) {
    if (/[/-]/u.test(match[1])) return hints;
    if (/^\s+(?:памят\S*|memory|storage)(?=$|\s)/u.test(text.slice(match.index + match[0].length))) continue;
    const value = Number(match[1].replace(",", ".")) / (/^[mм]/u.test(match[2]) ? 1000 : 1);
    if (speed !== undefined && speed !== value) return hints;
    speed = value;
  }
  hints.speedGbps = speed ?? null;
  return hints;
}

type Quantity = { value: number; unit: "ml" | "g" };
const quantityUnits: Record<string, { scale: number; unit: Quantity["unit"] }> = {
  мл: { scale: 1, unit: "ml" }, ml: { scale: 1, unit: "ml" }, л: { scale: 1000, unit: "ml" }, l: { scale: 1000, unit: "ml" },
  г: { scale: 1, unit: "g" }, g: { scale: 1, unit: "g" }, кг: { scale: 1000, unit: "g" }, kg: { scale: 1000, unit: "g" },
};
function packDimension(field: string): Quantity["unit"] | null {
  const key = normalized(field).replace(/ё/g, "е");
  if (/^(?:объем|volume)(?:,?\s*(?:мл|ml|л|l))?$/u.test(key)) return "ml";
  if (/^(?:масса|вес|weight|mass)(?:,?\s*(?:г|g|кг|kg))?$/u.test(key)) return "g";
  return null;
}
function parseQuantity(value: string, field?: string): Quantity | null {
  const match = /^(\d+(?:[.,]\d+)?)\s*(мл|ml|л|l|кг|kg|г|g)?$/u.exec(normalized(value));
  if (!match) return null;
  const suffix = match[2] ?? normalized(field ?? "").match(/(?:^|[\s,])(мл|ml|л|l|кг|kg|г|g)$/u)?.[1];
  if (!suffix) return null;
  const unit = quantityUnits[suffix];
  const amount = Number(match[1].replace(",", ".")) * unit.scale;
  return Number.isFinite(amount) && amount > 0 ? { value: amount, unit: unit.unit } : null;
}
function sameQuantity(a: Quantity, b: Quantity): boolean {
  return a.unit === b.unit && a.value === b.value;
}
function terms(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 200) return false;
  const plain = value.normalize("NFKC");
  return /[\p{L}\p{N}]/u.test(plain) && !/[\p{Cc}\p{Cf}:/<>"`{}\\=|+*;!?&]/u.test(plain) && !/(?:\b(?:or|and|not)\b|[\p{L}\p{N}]\.[\p{L}]|(?:^|\s)[-‐‑–—](?=[\p{L}\p{N}]))/iu.test(plain);
}
function immutableVariant(model: string, brand: string): string {
  return normalized(model).replace(normalized(brand), "").trim();
}
function phrase(text: string, value: string): boolean {
  const escaped = normalized(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}-])${escaped}(?=$|[^\\p{L}\\p{N}-])`, "u").test(text);
}
function hasProductCode(value: string): boolean {
  // Измерения и стандарты не задают артикул, оставшийся числовой индекс требует строгой модели
  const own = normalized(value)
    .replace(/(?:^|[^\p{L}\p{N}])usb\s*[1-4](?:\.\d+)?(?=$|[^\p{L}\p{N}])/gu, " ")
    .replace(/(?:^|[^\p{L}\p{N}])\d+(?:[.,]\d+)?\s*(?:мм|mm|см|cm|мл|ml|кг|kg|г|g|л|l|м|m|вт|w|gbps|гбит\/с|gb|гб|mah|мач|a|а|v|в|hz|гц|k|%)(?=$|[^\p{L}\p{N}])/gu, " ");
  return /\d/u.test(own);
}
export function validAlternatives(query: Query): boolean {
  if (!Object.hasOwn(query, "alternatives")) return true;
  const policy = query.alternatives;
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) return false;
  if (Object.keys(policy).some(key => !["brand", "category", "exactText", "widerText", "kind", "pack", "allowPack", "allowBrand", "replacementModel"].includes(key))) return false;
  if (query.url !== undefined || !terms(query.text) || !validSelection(query.selection) || query.selection.kind !== "product" || query.selection.models.length !== 1) return false;
  if (![policy.brand, policy.category, policy.exactText, policy.widerText].every(terms)) return false;
  if (policy.kind !== "descriptive" && policy.kind !== "coded") return false;
  if (typeof policy.allowPack !== "boolean" || typeof policy.allowBrand !== "boolean" || (!policy.allowPack && !policy.allowBrand)) return false;
  const model = normalized(query.selection.models[0]);
  if (!phrase(model, policy.brand) || !phrase(normalized(policy.exactText), policy.brand) || normalized(policy.exactText) !== normalized(query.text) || !phrase(normalized(policy.exactText), policy.category)) return false;
  if (!phrase(normalized(policy.widerText), policy.category)) return false;
  if (!policy.allowBrand && !phrase(normalized(policy.widerText), policy.brand)) return false;
  const coded = hasProductCode(model);
  if (policy.kind === "descriptive") {
    if (coded || policy.replacementModel !== undefined) return false;
    const immutable = immutableVariant(model, policy.brand);
    if (immutable.split(/\s+/u).some(word => word && (!phrase(normalized(policy.exactText), word) || !phrase(normalized(policy.widerText), word)))) return false;
  }
  if (policy.kind === "coded" && (!coded || policy.allowPack || policy.pack !== undefined || !contains(normalized(policy.exactText), model))) return false;
  if (policy.replacementModel !== undefined && (!terms(policy.replacementModel) || phrase(normalized(policy.replacementModel), policy.brand) || !hasProductCode(policy.replacementModel))) return false;
  if (!Array.isArray(query.requirements)) return false;
  if (policy.pack !== undefined) {
    const pack = policy.pack;
    if (!pack || typeof pack !== "object" || Array.isArray(pack) || Object.keys(pack).length !== 3 || Object.keys(pack).some(key => !["field", "value", "unit"].includes(key))) return false;
    if (!terms(pack.field) || !Number.isFinite(pack.value) || pack.value <= 0 || !["ml", "g"].includes(pack.unit) || packDimension(pack.field) !== pack.unit) return false;
    const required = query.requirements.filter(item => normalized(item.field) === normalized(pack.field));
    if (!required.length || required.some(item => { const quantity = parseQuantity(item.value, item.field); return !quantity || !sameQuantity(quantity, pack); })) return false;
    const exact = quantitiesInTitle(policy.exactText);
    if (!exact.length || exact.some(quantity => !sameQuantity(quantity, pack))) return false;
    if (!policy.allowPack) {
      const wider = quantitiesInTitle(policy.widerText);
      if (!wider.length || wider.some(quantity => !sameQuantity(quantity, pack))) return false;
    }
  } else if (policy.allowPack) return false;
  const variant = query.variantRequirements;
  if (variant) {
    const length = variant.lengthMm ? titleLength(policy.widerText) : null;
    if (length && variant.lengthMm && (length.min < variant.lengthMm.min || length.max > variant.lengthMm.max)) return false;
    if (variant.speedGbps !== undefined || variant.usb4 !== undefined) {
      const usb = titleUsb(policy.widerText);
      if (variant.speedGbps !== undefined && usb.speedGbps !== null && usb.speedGbps < variant.speedGbps) return false;
      if (variant.usb4 !== undefined && usb.usb4 !== null && usb.usb4 !== variant.usb4) return false;
    }
    const connectors = variant.connectors ? titleConnectors(policy.widerText) : null;
    if (connectors && variant.connectors && connectors.some((value, index) => value !== "usb_c" && value !== variant.connectors![index])) return false;
  }
  return true;
}
function quantitiesInTitle(title: string): Quantity[] {
  const values: Quantity[] = [];
  for (const match of normalized(title).matchAll(/(?:^|[^\p{L}\p{N}.,])(\d+(?:[.,]\d+)?\s*(?:мл|ml|л|l|кг|kg|г|g))(?=$|[^\p{L}\p{N}])/gu)) {
    const quantity = parseQuantity(match[1]);
    if (quantity) values.push(quantity);
  }
  return values;
}
function checkTechnical(query: Query, offer: Offer): "match" | "unknown" | "mismatch" {
  const required = query.variantRequirements;
  if (!required) return "match";
  const details = offer.variantDetails;
  if (details?.evidence.some(item => item.field === "variant_conflict")) return "mismatch";
  let unknown = false;
  if (required.lengthMm) {
    if (details?.lengthMm == null) unknown = true;
    else if (details.lengthMm < required.lengthMm.min || details.lengthMm > required.lengthMm.max) return "mismatch";
  }
  if (required.speedGbps !== undefined) {
    if (details?.speedGbps == null) unknown = true;
    else if (details.speedGbps < required.speedGbps) return "mismatch";
  }
  if (required.usb4 !== undefined) {
    if (details?.usb4 == null) unknown = true;
    else if (details.usb4 !== required.usb4) return "mismatch";
  }
  if (required.connectors) {
    if (!details?.connectors) unknown = true;
    else if (!required.connectors.every((value, index) => details.connectors![index] === value)) return "mismatch";
  }
  // Сертификат проверяется отдельно по конкретной модели, не наследуется из исходного запроса
  return unknown ? "unknown" : "match";
}
const identityFields = ["model", "manufacturer", "article", "sku", "variant", "city"] as const;
const flavors = [["ваниль", "vanilla"], ["карамель", "caramel"], ["шоколад", "chocolate"], ["клубника", "strawberry"], ["мята", "mint"], ["вишня", "cherry"], ["кокос", "coconut"], ["банан", "banana"], ["малина", "raspberry"], ["лимон", "lemon"]];

export function classifyProduct(query: Query, offer: Offer): ProductMatch {
  const evidence: Evidence[] = [];
  const result = (kind: "unknown" | "excluded"): ProductMatch => ({ kind, evidence });
  if (!query.alternatives) {
    const checked = query.selection ? checkSelection(query.selection, offer) : "unknown";
    if (checked === "match") return { kind: "exact", evidence };
    return result(checked === "mismatch" ? "excluded" : "unknown");
  }
  if (!validAlternatives(query)) return result("excluded");
  const policy = query.alternatives;
  const title = normalized(offer.title).split(compatibilityMarker)[0];
  const add = (field: string, value: string) => evidence.push({ field, value, url: offer.url, checkedAt: offer.checkedAt });
  // Перечень вариантов, набор и отрицание не доказывают свойства выбранного товара
  if (/(?:\d\s*[×xх*]\s*\d|[2-9]\d*\s*(?:шт\S*|бутыл\S*|упаков\S*|pcs|bottles)(?=$|[\s,.])|\bset\b|\bpack\b|\bwithout\b|\bno\b|(?:^|\s)(?:набор\S*|комплект\S*|ассорти|без|или|и)(?=$|\s)|\s\/\s)/u.test(title)) return result("unknown");
  let complete = true;
  let positive = false;
  const allEvidence = [...offer.evidence, ...(offer.variantDetails?.evidence ?? [])];
  // Количество отдельных бутылок не превращается в объём одной бутылки даже без указания в названии
  for (const item of allEvidence) {
    const field = normalized(item.field);
    if (!/^(?:(?:количество|число)\s+(?:(?:предметов|единиц|товаров)\s+)?(?:в\s+(?:одной\s+)?упаковке|упаковок|бутылок|предметов|штук)(?:,?\s*шт\.?)?|pack count|number of items)$/u.test(field)) continue;
    const count = /^(\d+)(?:[.,]0+)?(?:\s*(?:шт\.?|pcs))?$/u.exec(normalized(item.value));
    if (!count) return result("unknown");
    if (Number(count[1]) !== 1) return result("excluded");
  }
  function property(field: string, wanted: string): "match" | "unknown" | "mismatch" {
    const values = allEvidence.filter(item => normalized(item.field) === normalized(field));
    const identityField = identityFields.find(key => key === normalized(field));
    const identityValue = identityField ? offer[identityField] : null;
    if (identityValue !== null) values.push({ field, value: identityValue, url: offer.url, checkedAt: offer.checkedAt });
    const term = normalized(wanted);
    if (title.includes(`${term}-`) || title.includes(`-${term}`)) return "mismatch";
    if (values.some(item => normalized(item.value) !== normalized(wanted))) return "mismatch";
    if (["вкус", "flavor", "flavour"].includes(normalized(field))) {
      // Известный другой вкус — конфликт, отсутствие вкуса допускает уточнение карточки
      const wantedFlavor = flavors.find(words => words.includes(term));
      if (wantedFlavor && flavors.some(words => words !== wantedFlavor && words.some(word => phrase(title, word)))) return "mismatch";
    }
    if (phrase(title, wanted)) { add(field, wanted); positive = true; return "match"; }
    if (values.length) { evidence.push(...values); positive = true; return "match"; }
    return "unknown";
  }
  const category = property("category", policy.category);
  if (category === "mismatch") return result("excluded");
  if (category === "unknown") complete = false;
  const manufacturers = allEvidence.filter(item => ["manufacturer", "производитель"].includes(normalized(item.field))).map(item => item.value);
  if (offer.manufacturer) manufacturers.push(offer.manufacturer);
  if (manufacturers.some(value => normalized(value) !== normalized(manufacturers[0]))) return result("excluded");
  const brands = allEvidence.filter(item => ["бренд", "brand"].includes(normalized(item.field))).map(item => item.value);
  // У описательного товара доказанный бренд и изготовитель имеют разные роли
  const makers = policy.kind === "descriptive" && brands.length ? brands : [...manufacturers, ...brands];
  // Один токен перед категорией может задавать марку, многословный префикс может включать вкус или линию
  const beforeCategory = title.split(normalized(policy.category))[0].trim();
  if (/^[a-z][a-z\d-]*$/u.test(beforeCategory) && phrase(title, policy.category)) makers.push(beforeCategory);
  if (phrase(title, policy.brand)) makers.push(policy.brand);
  if (policy.kind === "coded" && policy.allowBrand && policy.replacementModel && checkSelection({ kind: "product", models: [policy.replacementModel] }, offer) === "match") {
    const replacementBrand = normalized(policy.replacementModel).split(/\s+(?=\S*\d)/u)[0];
    makers.push(replacementBrand);
  }
  const maker = makers[0];
  if (maker && makers.some(value => normalized(value) !== normalized(maker))) return result("excluded");
  const sameBrand = maker !== undefined && normalized(maker) === normalized(policy.brand);
  if (!maker) complete = false;
  else { add("brand", maker); positive = true; }
  const model = query.selection!.models[0];
  if (policy.kind === "descriptive") {
    if (hasProductCode(title) || (offer.model && hasProductCode(offer.model))) return result("excluded");
    const immutable = immutableVariant(model, policy.brand);
    if (offer.model && ![normalized(model), immutable].includes(normalized(offer.model))) return result("excluded");
    // Одно совпавшее слово не доказывает полный вкус или линию при лишних признаках
    const structuredImmutable = normalized(offer.model ?? "") === immutable || query.requirements.some(requirement =>
      normalized(requirement.value) === immutable && allEvidence.some(item => normalized(item.field) === normalized(requirement.field) && normalized(item.value) === immutable));
    if (immutable && !structuredImmutable) {
      let remainder = title;
      const aliases = flavors.find(words => words.includes(immutable)) ?? [immutable];
      for (const value of [maker, policy.category, ...aliases]) {
        if (!value) continue;
        const escaped = normalized(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        remainder = remainder.replace(new RegExp(`(^|[^\\p{L}\\p{N}-])${escaped}(?=$|[^\\p{L}\\p{N}-])`, "gu"), "$1 ");
      }
      remainder = remainder.replace(/\d+(?:[.,]\d+)?\s*(?:мл|ml|кг|kg|г|g|л|l|%)(?=$|[^\p{L}\p{N}])/gu, " ");
      if (/[\p{L}\p{N}]/u.test(remainder)) complete = false;
    }
    if (immutable && !phrase(title, immutable) && normalized(offer.model ?? "") !== immutable) {
      const proven = query.requirements.some(requirement => {
        if (normalized(requirement.value) !== immutable) return false;
        const checked = checkRequirement(requirement, offer);
        return !checked.unknown && !checked.mismatch;
      });
      if (!proven) complete = false;
    }
  } else {
    let selected = model;
    if (maker && !sameBrand) {
      if (!policy.allowBrand || !policy.replacementModel || !phrase(normalized(policy.replacementModel), maker)) return result("excluded");
      selected = policy.replacementModel;
    }
    const identity = checkSelection({ kind: "product", models: [selected] }, offer);
    if (identity === "mismatch") return result("excluded");
    if (identity === "unknown") complete = false;
    else add("model", selected);
  }
  const quantities = quantitiesInTitle(title);
  if (offer.variant) quantities.push(...quantitiesInTitle(offer.variant));
  for (const item of allEvidence) {
    if (["variant", "вариант"].includes(normalized(item.field))) {
      quantities.push(...quantitiesInTitle(item.value));
      continue;
    }
    if (!packDimension(item.field)) continue;
    const quantity = parseQuantity(item.value, item.field);
    if (!quantity) return result("unknown");
    quantities.push(quantity);
  }
  const quantity = quantities[0];
  if (quantity && quantities.some(value => !sameQuantity(value, quantity))) return result("excluded");
  if (policy.pack) {
    if (!quantity) complete = false;
    else {
      if (quantity.unit !== policy.pack.unit) return result("excluded");
      add(policy.pack.field, `${quantity.value} ${quantity.unit}`);
    }
  }
  for (const requirement of query.requirements) {
    if (policy.pack && normalized(requirement.field) === normalized(policy.pack.field)) continue;
    const checked = checkRequirement(requirement, offer);
    if (checked.mismatch) return result("excluded");
    const state = property(requirement.field, requirement.value);
    if (state === "mismatch") return result("excluded");
    if (state === "unknown") complete = false;
  }
  const technical = checkTechnical(query, offer);
  if (technical === "mismatch") return result("excluded");
  if (technical === "unknown") complete = false;
  if (!complete) return result(positive ? "unknown" : "excluded");
  evidence.push(...allEvidence);
  if (sameBrand) {
    if (policy.pack && quantity && !sameQuantity(quantity, policy.pack)) {
      if (!policy.allowPack) return result("excluded");
      return { kind: "pack", requested: `${policy.pack.value} ${policy.pack.unit}`, actual: `${quantity.value} ${quantity.unit}`, quantity, evidence };
    }
    return { kind: "exact", quantity, evidence };
  }
  if (!policy.allowBrand || !maker || (policy.pack && (!quantity || !sameQuantity(quantity, policy.pack)))) return result("excluded");
  return { kind: "brand", requested: policy.brand, actual: maker, quantity, evidence };
}
function hasVariantEvidence(query: Query, offer: Offer, immutable: string): boolean {
  const title = normalized(offer.title).split(compatibilityMarker)[0];
  const aliases = flavors.find(words => words.includes(immutable)) ?? [immutable];
  if (aliases.some(value => phrase(title, value))) return true;
  const model = normalized(offer.model ?? "");
  if (model === immutable || model === normalized(query.selection!.models[0])) return true;
  return query.requirements.some(requirement => {
    if (normalized(requirement.value) !== immutable) return false;
    const checked = checkRequirement(requirement, offer);
    return !checked.unknown && !checked.mismatch;
  });
}
export function groupCandidates(query: Query, offers: readonly Offer[]): { exact: Offer[]; pack: Offer[]; brand: Offer[]; deferred: Offer[]; reasons: string[] } {
  const exact: Offer[] = [];
  const partial: Offer[] = [];
  const pack: Offer[] = [];
  const brand: Offer[] = [];
  const deferred: Offer[] = [];
  const model = query.selection?.models[0];
  const immutable = query.alternatives?.kind === "descriptive" && model ? immutableVariant(model, query.alternatives.brand) : "";
  let excluded = 0;
  for (const offer of offers) {
    const match = classifyProduct(query, offer);
    if (match.kind === "exact") exact.push(offer);
    else if (match.kind === "pack") pack.push(offer);
    else if (match.kind === "brand") brand.push(offer);
    else if (match.kind === "unknown" && query.alternatives?.kind === "coded" && query.alternatives.allowBrand && match.evidence.some(item => item.field === "model" && item.value === query.alternatives!.replacementModel)) brand.push(offer);
    else if (match.kind === "unknown" && match.evidence.some(item => item.field === "brand" && normalized(item.value) === normalized(query.alternatives?.brand ?? ""))) {
      if (immutable && !hasVariantEvidence(query, offer, immutable)) deferred.push(offer);
      else partial.push(offer);
    } else excluded++;
  }
  exact.push(...partial);
  return { exact, pack, brand, deferred, reasons: excluded ? [`Исключено без доказательств допустимого товара: ${excluded}`] : [] };
}

export function selectCandidates(query: Query, offers: readonly Offer[]): { candidates: Offer[]; reasons: string[] } {
  const groups = Array.from({ length: Math.max(query.selection?.models.length ?? 0, 1) }, () => [] as { offer: Offer; unknown: number }[]);
  const unclear: { offer: Offer; unknown: number }[] = [];
  let identityExcluded = 0;
  let accessoryExcluded = 0;
  let unrelatedExcluded = 0;
  let variantExcluded = 0;
  for (const offer of offers) {
    const identity = query.selection ? checkSelection(query.selection, offer) : "match";
    if (identity === "mismatch") {
      if (query.selection?.kind === "product" && isReplacementAccessory(normalized(offer.title), query.selection.models)) accessoryExcluded++;
      else identityExcluded++;
      continue;
    }
    // Неизвестная карточка допустима к уточнению только при положительных признаках в выдаче
    if (identity === "unknown" && query.selection?.models.length && !hasModelEvidence(query.selection, offer)) {
      unrelatedExcluded++;
      continue;
    }
    const required = query.variantRequirements;
    const details = offer.variantDetails;
    let unknown = 0;
    let wrong = false;
    for (const requirement of query.requirements) {
      const checked = checkRequirement(requirement, offer);
      if (checked.mismatch) { wrong = true; break; }
      if (checked.unknown) unknown++;
    }
    if (wrong) { variantExcluded++; continue; }
    if (required?.lengthMm) {
      const conflict = details?.evidence.some(item => item.field === "variant_conflict" && item.value.toLowerCase() === "lengthmm");
      if (details?.lengthMm != null) {
        if (details.lengthMm < required.lengthMm.min || details.lengthMm > required.lengthMm.max) wrong = true;
      } else {
        const hint = conflict ? null : titleLength(offer.title);
        if (hint === null) unknown++;
        else if (hint.max < required.lengthMm.min || hint.min > required.lengthMm.max) wrong = true;
        else if (hint.min !== hint.max) unknown++;
      }
    }
    const usbHint = (required?.speedGbps !== undefined && details?.speedGbps == null) || (required?.usb4 !== undefined && details?.usb4 == null) ? titleUsb(offer.title) : null;
    if (required?.speedGbps !== undefined) {
      if (details?.speedGbps == null) {
        unknown++;
        const conflict = details?.evidence.some(item => item.field === "variant_conflict" && item.value.toLowerCase() === "speedgbps");
        if (!conflict && usbHint?.speedGbps != null && usbHint.speedGbps < required.speedGbps) wrong = true;
      } else if (details.speedGbps < required.speedGbps) wrong = true;
    }
    if (required?.usb4 !== undefined) {
      if (details?.usb4 == null) {
        unknown++;
        const conflict = details?.evidence.some(item => item.field === "variant_conflict" && item.value.toLowerCase() === "usb4");
        if (!conflict && usbHint?.usb4 != null && usbHint.usb4 !== required.usb4) wrong = true;
      } else if (details.usb4 !== required.usb4) wrong = true;
    }
    if (required?.connectors) {
      if (details?.connectors) {
        if (!required.connectors.every((value, index) => details.connectors![index] === value)) wrong = true;
      } else {
        const conflict = details?.evidence.some(item => item.field === "variant_conflict" && item.value.toLowerCase() === "connectors");
        const hint = conflict ? null : titleConnectors(offer.title);
        if (hint === null) unknown++;
        else {
          if (hint.includes("usb_c")) unknown++;
          for (let index = 0; index < 2; index++) {
            if (hint[index] === "usb_c") {
              if (required.connectors[index] === "other") wrong = true;
            } else if (hint[index] !== required.connectors[index]) wrong = true;
          }
        }
      }
    }
    if (wrong) { variantExcluded++; continue; }
    if (identity === "unknown") { unclear.push({ offer, unknown }); continue; }
    let index = 0;
    if (query.selection?.models.length) index = query.selection.models.findIndex(model => checkSelection({ ...query.selection!, models: [model] }, offer) === "match");
    groups[index].push({ offer, unknown });
  }
  const candidates: Offer[] = [];
  for (const group of groups) group.sort((a, b) => a.unknown - b.unknown);
  for (const group of groups) if (group.length) candidates.push(group[0].offer);
  for (const group of groups) for (let i = 1; i < group.length; i++) candidates.push(group[i].offer);
  unclear.sort((a, b) => a.unknown - b.unknown);
  for (const item of unclear) candidates.push(item.offer);
  const reasons: string[] = [];
  if (identityExcluded) reasons.push(`Исключено по модели или типу товара: ${identityExcluded}`);
  if (accessoryExcluded) reasons.push(`Исключены запчасти и аксессуары: ${accessoryExcluded}`);
  if (unrelatedExcluded) reasons.push(`Исключено без признаков выбранной модели: ${unrelatedExcluded}`);
  if (variantExcluded) reasons.push(`Исключено по обязательным свойствам варианта: ${variantExcluded}`);
  return { candidates, reasons };
}
