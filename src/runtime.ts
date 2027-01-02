import { checkBrowser, readPage, resumePage } from "./browser.ts";
import type { BrowserBinding, BrowserFailure } from "./browser.ts";
import { readAddress, readPublic } from "./http.ts";
import { compare } from "./compare.ts";
import { validSelection, selectCandidates, validAlternatives } from "./selection.ts";
import { verify, withVariantDetails } from "./verify.ts";
import { lookupCertification } from "./registry.ts";
import { searchDns, readDnsCard, readDnsDetails } from "./sources/dns.ts";
import { searchMarket, readMarketCard } from "./sources/yandex-market.ts";
import { searchOzon, readOzonCard } from "./sources/ozon.ts";
import type { Offer, OfferRef, PageData, PageRead, PageResult, PausedPage, Query, ShoppingIO, ShoppingResult, Source, Tool, VerifiedOffer } from "./types.ts";

const sources: Source[] = ["dns", "yandex_market", "ozon"];
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
function keys(value: unknown, allowed: string[]): value is Record<string, unknown> {
  return object(value) && Object.keys(value).every(key => allowed.includes(key));
}
const text = (value: unknown, maximum: number) => typeof value === "string" && value.trim().length > 0 && value.length <= maximum && !/[\x00-\x1f\x7f]/.test(value);
const nonnegative = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
function validQuery(query: unknown): query is Query {
  if (!keys(query, ["text", "url", "city", "sources", "requirements", "variantRequirements", "dnsDetails", "selection", "alternatives"])) return false;
  if (Object.hasOwn(query, "text") === Object.hasOwn(query, "url")) return false;
  if (Object.hasOwn(query, "selection") && (Object.hasOwn(query, "url") || !validSelection(query.selection))) return false;
  if (typeof query.city !== "string" || query.city.length > 80 || /[\x00-\x1f\x7f]/.test(query.city)) return false;
  if (!Array.isArray(query.requirements) || query.requirements.length > 100 || !query.requirements.every(item => keys(item, ["field", "value"]) && text(item.field, 200) && text(item.value, 2000))) return false;
  if (query.sources !== undefined && (!Array.isArray(query.sources) || !query.sources.length || query.sources.length > 3 || !query.sources.every(source => sources.includes(source)))) return false;
  if (Object.hasOwn(query, "url")) {
    if (!text(query.url, 2000)) return false;
    const source = sources.find(source => readAddress({ source, operation: "card", url: query.url as string }));
    if (!source || (Array.isArray(query.sources) && !query.sources.includes(source))) return false;
  } else if (!text(query.text, 200)) return false;
  if (query.dnsDetails !== undefined && (!keys(query.dnsDetails, ["stock", "history"]) || !Object.values(query.dnsDetails).every(value => typeof value === "boolean"))) return false;
  const variant = query.variantRequirements;
  if (variant !== undefined) {
    if (!keys(variant, ["lengthMm", "speedGbps", "connectors", "usb4", "certification"])) return false;
    if (variant.lengthMm !== undefined && (!keys(variant.lengthMm, ["min", "max"]) || !nonnegative(variant.lengthMm.min) || !nonnegative(variant.lengthMm.max) || variant.lengthMm.min > variant.lengthMm.max)) return false;
    if (variant.speedGbps !== undefined && (!nonnegative(variant.speedGbps) || variant.speedGbps === 0)) return false;
    if (variant.usb4 !== undefined && typeof variant.usb4 !== "boolean") return false;
    if (variant.connectors !== undefined && (!Array.isArray(variant.connectors) || variant.connectors.length !== 2 || !variant.connectors.every(value => ["usb_c_male", "usb_c_female", "other"].includes(value)))) return false;
    if (variant.certification !== undefined && !["usb_if", "thunderbolt", "either"].includes(variant.certification as string)) return false;
  }
  return validAlternatives(query as Query);
}
function matchesListing(listing: Offer, card: Offer): boolean {
  // Обогащение допустимо только после привязки к той же ссылке, SKU и продавцу
  for (const field of ["source", "url", "productId", "sku"] as const) if (!listing[field] || listing[field] !== card[field]) return false;
  if (listing.source !== "dns" && (!listing.sellerId || listing.sellerId !== card.sellerId)) return false;
  for (const field of ["model", "manufacturer", "article", "variant", "sellerId", "offerId"] as const) {
    if (listing[field] !== null && listing[field] !== card[field]) return false;
  }
  return true;
}
const adapters = {
  dns: { search: searchDns, card: readDnsCard },
  yandex_market: { search: searchMarket, card: readMarketCard },
  ozon: { search: searchOzon, card: readOzonCard },
};
type Session = {
  result: ShoppingResult;
  offers: VerifiedOffer[];
  notify: (result: ShoppingResult) => void;
  output: Promise<ShoppingResult>;
  source?: Source;
  paused?: PausedPage;
  release?: (result: PageResult) => void;
  continuing: boolean;
  binding?: BrowserBinding;
};
// tool принадлежит текущему диалогу, сырое состояние не попадает в ShoppingResult
const sessions = new WeakMap<Tool, Session>();
const snapshot = (session: Session) => structuredClone({ ...session.result, comparison: compare(session.offers) });
function pauseResult(session: Session, paused: PausedPage) {
  session.paused = paused;
  session.result.state = "paused";
  const url = new URL(paused.request.url);
  url.hash = "";
  session.result.pause = { source: paused.request.source, url: url.href, reason: paused.reason };
  const coverage = session.result.coverage.find(item => item.source === session.source);
  if (coverage) { coverage.status = "manual_check"; coverage.checkedAt = paused.checkedAt; }
}
function stop(session: Session, result: Extract<PageResult, { status: "stopped" }>) {
  session.result.state = "stopped";
  session.result.pause = null;
  session.result.stop = { reason: result.reason, evidence: result.evidence };
  if (result.reason === "uncertain_outcome") {
    const coverage = session.result.coverage.find(item => item.source === session.source);
    if (coverage) coverage.status = "technical_error";
  }
}
function reference(offer: Offer, city: string): OfferRef {
  return { source: offer.source, url: offer.url, city, productId: offer.productId, sku: offer.sku, sellerId: offer.sellerId, offerId: offer.offerId, variant: offer.variant, article: offer.article };
}
function completeIdentity(offer: Offer): boolean {
  return !!(offer.productId && offer.sku && (offer.source === "dns" || offer.sellerId));
}
const offerKey = (offer: Offer) => JSON.stringify([offer.url, offer.sku, offer.sellerId, offer.offerId, offer.variant]);
async function collect(session: Session, io: ShoppingIO, query: Query) {
  let hasReadableCard = false;
  async function check(source: Source, ref: OfferRef, listing?: Offer, opened?: Offer): Promise<boolean> {
    const coverage = session.result.coverage.find(item => item.source === source)!;
    if (!opened) coverage.checkedCards++;
    const card = opened ? { status: "ok" as const, offer: opened } : await adapters[source].card(ref, io);
    coverage.checkedAt = new Date().toISOString();
    if (card.status === "stopped") { stop(session, card); return false; }
    if (card.status !== "ok") {
      if (card.status !== "unrecognized" || !hasReadableCard) coverage.status = card.status === "paused" ? "manual_check" : card.status;
      const reason = card.status === "paused" ? "Карточка не подтверждена" : `Карточка не подтверждена (${card.reason}): ${ref.url}`;
      coverage.reasons.push(reason);
      if (listing) session.offers.push({ offer: listing, status: "insufficient_data", reasons: [reason], proof: null, priceChanged: false });
      return true;
    }
    hasReadableCard = true;
    // Нормализация обязательна до выбора записи сертификации
    const offer = withVariantDetails(card.offer);
    let proof = null;
    if (query.variantRequirements?.certification) {
      proof = await lookupCertification(offer, io, query.variantRequirements.certification);
      if (proof.status === "stopped") { stop(session, proof); return false; }
    }
    const verified = verify(query, listing ?? offer, offer, proof);
    const matched = !listing || matchesListing(listing, offer);
    if (!completeIdentity(offer) || !matched) {
      if (verified.status === "confirmed") verified.status = "insufficient_data";
      verified.reasons.push("Не подтверждена полная идентичность предложения");
    }
    session.offers.push(verified);
    coverage.status = "candidates";
    if (source === "dns" && (query.dnsDetails?.stock || query.dnsDetails?.history)) {
      const details = await readDnsDetails(reference(offer, query.city), io);
      if (details.status === "stopped") { stop(session, details); return false; }
      verified.dnsDetails = details;
      if (details.status !== "ok") coverage.reasons.push("Дополнительные сведения DNS недоступны");
      else coverage.reasons.push(...details.reasons);
    }
    return true;
  }
  if (!query.city?.trim()) {
    for (const coverage of session.result.coverage) coverage.reasons = ["Уточните город до проверки региональных условий"];
    return;
  }
  for (const coverage of session.result.coverage) {
    const source = coverage.source;
    hasReadableCard = false;
    session.source = source;
    coverage.reasons = [];
    if (query.url) {
      coverage.candidates = 1;
      if (!await check(source, { source, url: query.url, city: query.city })) return;
      continue;
    }
    const seen = new Set<string>();
    const openedCards = new Map<string, Offer>();
    const candidates: Offer[] = [];
    const models = query.selection?.models;
    const twoModels = models?.length === 2;
    let collectionFailed = false;
    let duplicates = 0;
    for (let page = 1; page <= 2; page++) {
      coverage.pages++;
      let searchQuery = query;
      if (models?.length) searchQuery = { ...query, text: models[twoModels ? page - 1 : 0] };
      const listing = await adapters[source].search(searchQuery, twoModels ? 1 : page, io);
      if (query.selection && coverage.candidates > 0 && listing.status === "empty") coverage.status = "candidates";
      else if (coverage.checkedCards === 0 || (listing.status !== "candidates" && listing.status !== "empty")) coverage.status = listing.status;
      coverage.checkedAt = listing.checkedAt;
      coverage.reasons.push(...listing.reasons);
      if (listing.stopped) { stop(session, { status: "stopped", ...listing.stopped }); return; }
      if (listing.status === "manual_check") {
        stop(session, { status: "stopped", reason: "unsupported", evidence: listing.evidence });
        coverage.reasons.push("Нужна ручная проверка источника, автоматическое продолжение остановлено");
        return;
      }
      if (listing.status !== "candidates" && listing.status !== "empty") {
        collectionFailed = true;
        if (query.selection && candidates.length) {
          coverage.limited = true;
          coverage.reasons.push("Собранные предложения не проверены из-за сбоя следующей выдачи");
        }
        break;
      }
      if (listing.status === "empty" && !twoModels) break;
      if (!query.selection && page === 2) coverage.limited = true;
      if (query.selection && listing.hasNextPage && (twoModels || page === 2)) {
        coverage.limited = true;
        coverage.reasons.push("Следующая страница выдачи не проверена из-за общего лимита страниц");
      }
      coverage.candidates += listing.offers.length;
      for (const candidate of listing.offers) {
        const key = offerKey(candidate);
        if (seen.has(key)) { duplicates++; continue; }
        if (!query.selection && coverage.checkedCards === 5) { coverage.limited = true; break; }
        seen.add(key);
        if (query.selection) {
          candidates.push(query.variantRequirements ? withVariantDetails(candidate) : candidate);
          if (candidate === listing.openedCard) {
            openedCards.set(key, candidate);
            coverage.checkedCards++;
          }
        } else if (!await check(source, reference(candidate, query.city), candidate)) return;
      }
      if (query.selection) {
        if (!twoModels && !listing.hasNextPage) break;
      } else {
        if (coverage.checkedCards === 5 && listing.hasNextPage) coverage.limited = true;
        if (coverage.checkedCards === 5 || !listing.hasNextPage) break;
      }
    }
    if (query.selection && duplicates) coverage.reasons.push(`Пропущены повторные предложения выдачи: ${duplicates}`);
    if (query.selection && !collectionFailed) {
      const selected = selectCandidates(query, candidates);
      coverage.reasons.push(...selected.reasons);
      // Уже прочитанную DNS-карточку проверяем даже при известном конфликте требований
      for (const candidate of candidates) {
        const opened = openedCards.get(offerKey(candidate));
        if (opened && !selected.candidates.includes(candidate) && !await check(source, reference(candidate, query.city), candidate, opened)) return;
      }
      let unchecked = 0;
      for (const candidate of selected.candidates) {
        const opened = openedCards.get(offerKey(candidate));
        if (!opened && coverage.checkedCards === 5) { unchecked++; continue; }
        if (!await check(source, reference(candidate, query.city), candidate, opened)) return;
      }
      if (unchecked) {
        coverage.limited = true;
        coverage.reasons.push(`Не проверены подходящие кандидаты сверх пяти карточек: ${unchecked}`);
      }
    }
    if (coverage.limited) coverage.reasons.push("Проверено не более двух страниц и пяти разных карточек, это не минимум всего рынка");
  }
}
export async function prepareShopping(tool: Tool): Promise<BrowserFailure | { status: "prepared"; run: (tool: Tool, query: Query) => Promise<ShoppingResult | BrowserFailure> }> {
  const checked = await checkBrowser(tool);
  if ("status" in checked) return checked;
  // Замыкание не удерживает первый tool, функции, права или сырой ответ
  return preparedRun(checked);
}
function preparedRun(binding: BrowserBinding): { status: "prepared"; run: (tool: Tool, query: Query) => Promise<ShoppingResult | BrowserFailure> } {
  let used = false;
  return { status: "prepared", async run(tool, query) {
    if (used) return { status: "stopped", reason: "unsupported", diagnostics: [{ field: "browser_diagnostic", value: "guard:none:preparation_used" }] };
    used = true;
    return executeShopping(tool, query, binding);
  } };
}
export async function runShopping(tool: Tool, query: Query): Promise<ShoppingResult> {
  return executeShopping(tool, query) as Promise<ShoppingResult>;
}
async function executeShopping(tool: Tool, query: Query, binding?: BrowserBinding): Promise<ShoppingResult | BrowserFailure> {
  if (!validQuery(query)) return { query: { text: "", city: "", requirements: [] }, comparison: compare([]), coverage: [], state: "stopped", pause: null, stop: { reason: "unsupported", evidence: [] } };
  const active = sessions.get(tool);
  if (active) return active.paused ? snapshot(active) : active.output;
  query = structuredClone(query);
  let selected = [...new Set(query.sources ?? sources)];
  if (query.url) selected = sources.filter(source => readAddress({ source, operation: "card", url: query.url! }));
  const result: ShoppingResult = { query, comparison: compare([]), coverage: selected.map(source => ({ source, status: "technical_error", pages: 0, candidates: 0, checkedCards: 0, limited: false, reasons: ["Источник ещё не проверен"], checkedAt: new Date().toISOString() })), state: "complete", pause: null, stop: null };
  if (!selected.length) return { ...result, state: "stopped", stop: { reason: "unsupported", evidence: [] } };
  const { promise: output, resolve: notify } = Promise.withResolvers<ShoppingResult>();
  const session: Session = { result, offers: [], notify, output, continuing: false, binding };
  sessions.set(tool, session);
  if (binding && query.city.trim()) {
    const checked = await checkBrowser(tool, binding);
    if ("status" in checked) {
      result.state = "stopped";
      result.stop = { reason: checked.reason, evidence: [] };
      sessions.delete(tool);
      session.notify(snapshot(session));
      return checked;
    }
  }
  const io: ShoppingIO = {
    readPublic,
    resumePage: paused => resumePage(tool, paused, binding),
    async readPage<T extends PageData>(request: PageRead<T>): Promise<PageResult<T>> {
      let read: PageResult = await readPage(tool, request, binding);
      while (read.status === "paused") {
        pauseResult(session, read.paused);
        const continuation = Promise.withResolvers<PageResult>();
        session.release = continuation.resolve;
        session.continuing = false;
        session.notify(snapshot(session));
        read = await continuation.promise;
        session.result.pause = null;
        session.result.state = "complete";
      }
      return read as PageResult<T>;
    },
  };
  void collect(session, io, query).catch(() => {
    stop(session, { status: "stopped", reason: "uncertain_outcome", evidence: [] });
  }).finally(() => {
    sessions.delete(tool);
    session.notify(snapshot(session));
  });
  return output;
}
export async function resumeShopping(tool: Tool, decision: "continue" | "cancel"): Promise<ShoppingResult | null> {
  const session = sessions.get(tool);
  if (!session?.paused || !session.release || session.continuing) return null;
  if (decision !== "continue" && decision !== "cancel") return null;
  session.continuing = true;
  const { promise: output, resolve } = Promise.withResolvers<ShoppingResult>();
  session.notify = resolve;
  session.output = output;
  const paused = session.paused;
  const release = session.release;
  session.paused = undefined;
  session.release = undefined;
  if (decision === "cancel") release({ status: "stopped", reason: "cancelled", evidence: [] });
  else release(await resumePage(tool, paused, session.binding));
  return output;
}
