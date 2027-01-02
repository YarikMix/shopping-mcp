import { readAddress } from "./http.ts";
import type { PageData, PageIdentity, PageRead, PageResult, PausedPage, StopReason, Tool } from "./types.ts";

type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue => value !== null && typeof value === "object" && !Array.isArray(value);
const toolName = (name: string) => `mcp__chrome_devtools_${name}`;
class Stop extends Error {
  constructor(readonly reason: StopReason) { super(reason); }
}
const stop = (reason: StopReason): never => { throw new Stop(reason); };
const temporary = new WeakMap<Tool, Set<string>>();
const pausedDocuments = new WeakMap<PageRead, { documentId: string; href: string }>();
const identityKey = (identity: PageIdentity) => `${identity.browserGeneration}:${identity.targetId}:${identity.pageId}`;
const releaseKeys = ["upstreamVersion", "pluginVersion", "sourceCommit", "buildKind"];
// Только документированные коды безопасны для публичного свидетельства
const safeErrorCodes: Record<string, true> = {
  PERMISSION_DENIED: true, BROWSER_CALL_UNCERTAIN: true, CANCELLED: true, TAB_LIST_REQUIRED: true, SESSION_IN_USE: true,
  BROWSER_POOL_CLOSED: true, BROWSER_BOOTSTRAP_FAILED: true, BROWSER_VERSION_MISMATCH: true, BROWSER_CATALOG_MISMATCH: true,
  BROWSER_PROFILE_UNSUPPORTED: true, INVALID_BROWSER_ARGUMENTS: true, EVALUATE_SCRIPT_SYNTAX_ERROR: true,
};
const allowedFields: Record<string, true> = {
  source: true, status: true, offers: true, page: true, hasNextPage: true, checkedAt: true, reasons: true, evidence: true, offer: true,
  url: true, title: true, productId: true, sku: true, model: true, manufacturer: true, article: true, variant: true, variantDetails: true,
  lengthMm: true, speedGbps: true, connectors: true, usb4: true, sellerId: true, offerId: true, city: true, priceKopecks: true,
  conditionalPrice: true, kopecks: true, condition: true, feeKopecks: true, inStock: true, orderable: true, field: true, value: true,
  reason: true, guid: true, cityId: true, stores: true, storeId: true, name: true, maxCount: true, maxCountWithWrapped: true,
  displayCount: true, onOrder: true, storesComplete: true, weeklyPrices: true, week: true, averageKopecks: true, registry: true,
  resultId: true, searchKey: true,
};

// Сырые ответы инструмента и неизвестные поля никогда не покидают транспорт
function fields(value: unknown, depth = 0): unknown {
  if (depth > 12) stop("unsupported");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") { if (!Number.isFinite(value)) stop("unsupported"); return value; }
  if (typeof value === "string") {
    if (value.length > 2000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(value)) stop("unsupported");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 500) stop("unsupported");
    return value.map(item => fields(item, depth + 1));
  }
  if (!object(value)) stop("unsupported");
  const result: RecordValue = {};
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(allowedFields, key)) continue;
    if (key === "url") {
      if (typeof item !== "string") stop("unsupported");
      let safe: URL | null = null;
      for (const source of ["dns", "ozon", "yandex_market", "usb_if", "thunderbolt"] as const) {
        for (const operation of ["search", "card", "certification", "dns_details"] as const) {
          safe = readAddress({ source, operation, url: item } as PageRead);
          if (safe) break;
        }
        if (safe) break;
      }
      if (!safe) stop("unsupported");
      safe.hash = "";
      result[key] = safe.href;
    } else result[key] = fields(item, depth + 1);
  }
  return result;
}

function modelInSlug(model: string, slug: string): boolean {
  const compact = model.normalize("NFKC").toLowerCase().trim().replace(/[‐‑–—_]/g, "-").replace(/(?<=[a-z])[ -]+(?=\d)|(?<=\d)[ -]+(?=[a-z])/g, "");
  const parts = compact.split(/[ -]+/);
  if (parts.some(part => !/^[a-z0-9]+$/.test(part))) return false;
  const pattern = parts.map(part => part.replace(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/g, "[-_]?")).join("[-_]+");
  return new RegExp(`(?:^|[-_])${pattern}(?=$|[-_](?!\\d))`, "i").test(slug);
}

// Канонизация разрешена лишь до первого снимка и только для наблюдаемых маршрутов
function firstArrival(input: PageRead, requested: URL, current: URL): boolean {
  if (current.href === requested.href) return true;
  if (current.origin !== requested.origin || current.username || current.password || current.hash) return false;
  const values = current.searchParams;
  if (new Set(values.keys()).size !== [...values].length) return false;
  const exact = (allowed: Record<string, string | RegExp>) => [...values].every(([key, value]) => {
    const rule = allowed[key];
    return typeof rule === "string" ? value === rule : rule?.test(value) === true;
  });
  if (input.source === "dns" && input.operation === "search" && requested.pathname === "/search/" && requested.searchParams.get("p") === "1") {
    const q = requested.searchParams.get("q");
    const card = /^\/product\/[a-fA-F0-9]{16}\/([A-Za-z0-9_-]+)\/$/.exec(current.pathname);
    if (q && input.exactModel === q && card && current.href === `${current.origin}${current.pathname}` && readAddress({ source: "dns", operation: "card", url: current.href }) && modelInSlug(q, card[1])) return true;
    if (!q || values.get("q") !== q) return false;
    if (current.pathname === "/search/") return exact({ q, p: "1", category: /^[a-fA-F0-9]{16}$/ });
    return /^\/catalog\/[a-fA-F0-9]{16}\/[A-Za-z0-9_-]+\/$/.test(current.pathname) && values.get("stock") === "now-today-tomorrow-later-out_of_stock" && values.get("order") === "popular" && exact({ q, stock: "now-today-tomorrow-later-out_of_stock", order: "popular" });
  }
  if (input.source === "yandex_market" && input.operation === "card" && current.pathname === requested.pathname) {
    if (!readAddress({ ...input, url: current.href })) return false;
    const aliases = ["wareId", "offerid", "do-waremd5"];
    const requestedOffer = aliases.map(key => requested.searchParams.get(key)).find(value => value !== null);
    const currentOffer = aliases.map(key => values.get(key)).find(value => value !== null);
    if (requestedOffer && currentOffer !== requestedOffer) return false;
    for (const [key, value] of requested.searchParams) {
      if (!aliases.includes(key) && values.get(key) !== value) return false;
    }
    return [...values.keys()].every(key => requested.searchParams.has(key) || key === "nid" || key === "do-waremd5" || (key === "wareId" && requestedOffer !== undefined));
  }
  if (input.source === "ozon") {
    if (input.operation === "card" && current.pathname === requested.pathname) {
      const clean = new URL(current.href);
      const sh = clean.searchParams.get("sh");
      if (!sh || !/^[A-Za-z0-9_-]{1,100}$/.test(sh)) return false;
      clean.searchParams.delete("sh");
      return clean.href === requested.href;
    }
    if (input.operation === "search" && requested.pathname === "/search/" && requested.searchParams.get("page") === "1") {
      const text = requested.searchParams.get("text");
      if (!text || values.get("text") !== text) return false;
      if (current.pathname === "/search/" && values.get("from_global") === "true") return exact({ text, from_global: "true", __rr: "1" });
      if (/^\/category\/[A-Za-z0-9_-]+\/$/.test(current.pathname)) {
        return values.get("category_was_predicted") === "true" && values.get("deny_category_prediction") === "true" &&
          exact({ text, category_was_predicted: "true", deny_category_prediction: "true" });
      }
      const servicePair = (!values.has("__rr") && !values.has("abt_att")) || (values.get("__rr") === "1" && values.get("abt_att") === "1");
      if (!servicePair) return false;
      if (current.pathname === "/search/") {
        return values.get("page") === "1" && exact({ text, page: "1", __rr: "1", abt_att: "1" });
      }
      const flags = { brand_was_predicted: "true", category_was_predicted: "true", deny_category_prediction: "true" };
      return /^\/category\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/$/.test(current.pathname) && Object.entries(flags).every(([key, value]) => values.get(key) === value) && exact({ text, ...flags, __rr: "1", abt_att: "1" });
    }
  }
  return false;
}

export async function readPage<T extends PageData>(tool: Tool, input: PageRead<T>): Promise<PageResult<T>> {
  let operation = "get_server_version";
  let evidenceUrl = "";
  let failureCode: string | undefined;
  let failureOperation: string | undefined;
  try {
    const url = readAddress(input);
    if (!url || typeof input.extractor !== "string" || !input.extractor.trim() || input.extractor.length > 100_000 || typeof input.decode !== "function") stop("unsupported");
    evidenceUrl = `${url.origin}${url.pathname}${url.search}`;
    const request = { ...input, identity: input.identity ? { ...input.identity } : undefined };
    let identity = request.identity;
    if (identity && identity.origin !== url.origin) stop("origin_changed");
    let generation = identity?.browserGeneration;
    let grants: string[] | undefined;
    let release: RecordValue | undefined;
    const required = ["get_server_version", "list_pages", "take_snapshot", "evaluate_script", ...(!identity ? ["new_page", "close_page"] : [])];
    const available = (name: string) => typeof tool[toolName(name)] === "function" && grants?.includes(toolName(name));
    async function call(name: string, args: RecordValue = {}) {
      operation = name;
      if (typeof tool[toolName(name)] !== "function") stop("unsupported");
      if (grants && !available(name)) stop("permission_lost");
      let result: unknown;
      try { result = await tool[toolName(name)]({ ...args, ...(generation ? { browserGeneration: generation } : {}) }); }
      catch (error) { if (error instanceof Error && error.name === "AbortError") stop("cancelled"); stop("uncertain_outcome"); }
      if (!object(result) || !object(result.details) || !object(result.details.structuredContent)) stop("unsupported");
      const data = result.details.structuredContent;
      if (result.hasError === true || result.isError === true || result.details.isError === true || data.errorCode !== undefined) {
        failureCode = typeof data.errorCode === "string" && Object.hasOwn(safeErrorCodes, data.errorCode) ? data.errorCode : "unknown";
        failureOperation = name;
      }
      const meta = data.agentBrowser;
      if (!object(meta) || typeof meta.generation !== "string" || !meta.generation || meta.structured !== true) stop("unsupported");
      if ((generation && generation !== meta.generation) || data.reconnected === true) stop("generation_changed");
      generation = meta.generation;
      if (!Array.isArray(meta.tools) || !meta.tools.every(name => typeof name === "string")) stop("permission_lost");
      grants = meta.tools as string[];
      const missing = required.find(name => !available(name));
      if (missing) { operation = missing; stop("permission_lost"); }
      if (failureCode !== undefined) {
        if (failureCode === "PERMISSION_DENIED") stop("denied");
        if (failureCode === "CANCELLED") stop("cancelled");
        stop("uncertain_outcome");
      }
      return { data, raw: result.details.rawContent };
    }
    async function version() {
      const { data } = await call("get_server_version");
      if (
        typeof data.upstreamVersion !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(data.upstreamVersion) ||
        typeof data.sourceCommit !== "string" || !/^[a-fA-F0-9]{40}$/.test(data.sourceCommit) ||
        data.pluginVersion !== `${data.upstreamVersion}-y.${data.sourceCommit.slice(0, 7)}` || data.buildKind !== "release"
      ) stop("unsupported");
      if (release && releaseKeys.some(key => release![key] !== data[key])) stop("unsupported");
      release = Object.fromEntries(releaseKeys.map(key => [key, data[key]]));
      return data;
    }
    async function mine() {
      const { data } = await call("list_pages", { ownership: "mine" });
      if (data.pages === undefined) return [];
      if (!Array.isArray(data.pages)) stop("unsupported");
      return data.pages;
    }
    function verify(pages: unknown[]) {
      if (!identity) stop("target_lost");
      const matches = pages.filter(page => object(page) && page.targetId === identity!.targetId);
      if (matches.length !== 1 || !object(matches[0]) || matches[0].id !== identity.pageId) stop("target_lost");
      const page = matches[0];
      if (!object(page.ownership) || page.ownership.state !== "self") stop("ownership_lost");
      if (typeof page.url !== "string") stop("origin_changed");
      let current: URL;
      try { current = new URL(page.url); } catch { return stop("origin_changed"); }
      if (current.origin !== identity.origin) stop("origin_changed");
      if (acceptedHref ? current.href !== acceptedHref : !firstArrival(input, url!, current)) stop("uncertain_outcome");
      // Точный DNS-поиск фиксируется уже по первому наблюдению, до корня снимка
      if (input.source === "dns" && input.operation === "search" && input.exactModel !== undefined) acceptedHref = current.href;
      if (page.dialog !== undefined && page.dialog !== null) stop("uncertain_outcome");
    }
    const pausedDocument = pausedDocuments.get(input);
    let documentId = pausedDocument?.documentId;
    let acceptedHref = pausedDocument?.href;
    async function documentGuard() {
      verify(await mine());
      const { data } = await call("take_snapshot", { pageId: identity!.pageId });
      const root = data.snapshot;
      if (!object(root) || root.role !== "RootWebArea" || typeof root.id !== "string" || !root.id || typeof root.url !== "string") stop("unsupported");
      const snapshotUrl = new URL(root.url);
      if (snapshotUrl.origin !== identity!.origin) stop("origin_changed");
      if (acceptedHref ? snapshotUrl.href !== acceptedHref : !firstArrival(input, url!, snapshotUrl)) stop("uncertain_outcome");
      if (documentId !== undefined && root.id !== documentId) stop("uncertain_outcome");
      documentId = root.id;
      acceptedHref = snapshotUrl.href;
      const pending = [root];
      while (pending.length) {
        const node = pending.pop()!;
        if (node.role === "dialog" || node.role === "alertdialog") stop("uncertain_outcome");
        if (node !== root && ["RootWebArea", "Iframe", "iframe"].includes(String(node.role))) continue;
        if (Array.isArray(node.children)) for (const child of node.children) if (object(child)) pending.push(child);
      }
      verify(await mine());
    }
    const initialVersion = await version();
    const pages = await mine();
    if (identity) verify(pages);
    else {
      if (!object(initialVersion.agentBrowser) || initialVersion.agentBrowser.background !== true) stop("unsupported");
      const { data } = await call("new_page", { url: url.href, timeout: 15_000 });
      const created = data.createdPage;
      if (!object(created) || !Number.isSafeInteger(created.id) || (created.id as number) < 0 || typeof created.targetId !== "string" || !created.targetId || /[\s\x00-\x1f\x7f]/.test(created.targetId)) stop("target_lost");
      if (pages.some(page => object(page) && (page.id === created.id || page.targetId === created.targetId))) stop("target_lost");
      identity = { targetId: created.targetId, pageId: created.id as number, browserGeneration: generation!, origin: url.origin };
      const owned = temporary.get(tool) ?? new Set<string>();
      owned.add(identityKey(identity));
      temporary.set(tool, owned);
      verify(await mine());
    }
    await documentGuard();
    const evaluated = await call("evaluate_script", { pageId: identity.pageId, function: request.extractor, dialogAction: "dismiss", waitForStableDom: false });
    await documentGuard();
    await version();
    // evaluate_script возвращает JSON в штатном fenced-блоке, не в structuredContent
    const raw = evaluated.raw;
    let text = "";
    if (typeof raw === "string") text = raw;
    else if (Array.isArray(raw)) text = raw.filter(object).filter(part => part.type === "text").map(part => part.text).filter((part): part is string => typeof part === "string").join("\n");
    const matches = [...text.matchAll(/Script ran on page and returned:\s*```json\s*\n([\s\S]*?)\n```/g)];
    if (matches.length !== 1 || matches[0][1].length > 1024 * 1024) stop("unsupported");
    let payload: unknown;
    try { payload = JSON.parse(matches[0][1]); } catch { return stop("unsupported"); }
    if (!object(payload) || payload.origin !== identity.origin) stop("origin_changed");
    const checkedAt = new Date().toISOString();
    if (payload.status === "captcha" || payload.status === "login") {
      const pausedRequest = { ...request, identity };
      pausedDocuments.set(pausedRequest, { documentId: documentId!, href: acceptedHref! });
      return { status: "paused", paused: { identity, request: pausedRequest, reason: payload.status, checkedAt, evidence: [] } };
    }
    if (payload.status === "dialog") stop("uncertain_outcome");
    if (payload.status !== "ok") stop("unsupported");
    const decoded = request.decode(fields(payload.data));
    const data = fields(decoded) as T;
    if (!object(data) || typeof data.status !== "string" || !["ok", "candidates", "empty", "blocked", "manual_check", "unrecognized", "technical_error", "confirmed", "not_found", "unavailable", "mismatch"].includes(data.status)) stop("unsupported");
    if (temporary.get(tool)?.has(identityKey(identity))) {
      verify(await mine());
      await call("close_page", { pageId: identity.pageId });
      temporary.get(tool)!.delete(identityKey(identity));
    }
    return { status: "ok", data, identity, checkedAt, url: acceptedHref };
  } catch (error) {
    const reason = error instanceof Stop ? error.reason : "uncertain_outcome";
    const evidence = [];
    if (evidenceUrl && (reason === "unsupported" || reason === "permission_lost")) evidence.push({
      field: "browser_requirement",
      value: `${operation}: нужен совместимый нативный плагин со structuredContent, текущими grants и browserGeneration; JavaScript требует права evaluate_script и явного pageId`,
      url: evidenceUrl,
      checkedAt: new Date().toISOString(),
    });
    if (evidenceUrl && (failureCode !== undefined || reason === "uncertain_outcome" || reason === "denied")) evidence.push({
      field: "browser_operation", value: `${failureOperation ?? operation}: ${failureCode ?? reason}`, url: evidenceUrl, checkedAt: new Date().toISOString(),
    });
    return { status: "stopped", reason, evidence };
  }
}

export async function resumePage(tool: Tool, paused: PausedPage): Promise<PageResult> {
  const request = { ...paused.request, identity: { ...paused.identity } };
  const documentId = pausedDocuments.get(paused.request);
  if (!documentId) return { status: "stopped", reason: "uncertain_outcome", evidence: [] };
  pausedDocuments.set(request, documentId);
  return readPage(tool, request);
}
