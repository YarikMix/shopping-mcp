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
export type BrowserFailure = { status: "stopped"; reason: StopReason; diagnostics: { field: string; value: string }[] };
export type BrowserBinding = { generation: string; release: Record<string, string> };
type FailureCause = "invalid_request" | "missing_function" | "missing_grant" | "invalid_grants" | "malformed_response" |
  "cancelled" | "exception" | "generation_changed" | "reconnected" | "invalid_release" | "release_changed" |
  "target_lost" | "ownership_lost" | "origin_changed" | "first_url_rejected" | "href_changed" |
  "snapshot_url_mismatch" | "document_changed" | "dialog" | "extraction_failed" | "decode_failed";
// Стадии подтверждены протоколом ToolHandler и session-pool, неизвестные строки не отражаются
const safeStages: Record<string, true> = { setup: true, admission: true, queue: true, availability: true, validation: true, response: true, tool: true };
const validCreatedPage = (value: unknown): value is RecordValue & { id: number; targetId: string } =>
  object(value) && Number.isSafeInteger(value.id) && (value.id as number) >= 0 &&
  typeof value.targetId === "string" && !!value.targetId && !/[\s\x00-\x1f\x7f]/.test(value.targetId);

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

type OzonReason = "credentials" | "fragment" | "duplicate_parameter" | "unexpected_path" | "text_missing" | "text_changed" |
  "page_changed" | "unknown_parameter" | "required_flag" | "invalid_value" | "incompatible_parameters" | "card_changed";
type OzonRoute = "search" | "category_one" | "category_two" | "product" | "other";
type OzonArrival = { allowed: true } | { allowed: false; route: `search:${OzonRoute}` | `card:${OzonRoute}`; reason: OzonReason; parameters: string };

function containsOzonBrand(text: string, brand: string | undefined): boolean {
  if (!brand) return false;
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
  const needle = normalize(brand);
  if (!needle) return false;
  const haystack = normalize(text);
  let offset = 0;
  while ((offset = haystack.indexOf(needle, offset)) !== -1) {
    if (!/[\p{L}\p{N}]$/u.test(haystack.slice(0, offset)) && !/^[\p{L}\p{N}]/u.test(haystack.slice(offset + needle.length))) return true;
    offset++;
  }
  return false;
}

// Решение и безопасный профиль используют одни правила без отражения данных назначения
function ozonArrival(input: PageRead, requested: URL, current: URL): OzonArrival {
  if (current.href === requested.href) return { allowed: true };
  const values = current.searchParams;
  let route: OzonRoute = "other";
  if (current.pathname === "/search/") route = "search";
  else if (/^\/category\/[A-Za-z0-9_-]+\/$/.test(current.pathname)) route = "category_one";
  else if (/^\/category\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/$/.test(current.pathname)) route = "category_two";
  else if (/^\/product\/[A-Za-z0-9_-]*\d+\/$/.test(current.pathname)) route = "product";
  const card = input.operation === "card";
  const rules: Record<string, (value: string) => boolean> = card ? {
    seller: value => value === requested.searchParams.get("seller"),
    oos_search: value => value === "false",
    sh: value => /^[A-Za-z0-9_-]{1,100}$/.test(value),
  } : {
    text: value => value === requested.searchParams.get("text"),
    page: value => value === requested.searchParams.get("page"),
    from_global: value => value === "true",
    category_was_predicted: value => value === "true",
    deny_category_prediction: value => value === "true",
    brand_was_predicted: value => value === "true",
    brand: value => /^[1-9]\d{0,14}$/.test(value),
    __rr: value => value === "1",
    abt_att: value => value === "1",
  };
  let unknown = false;
  let duplicate = false;
  const seen = new Set<string>();
  for (const key of values.keys()) {
    if (seen.has(key)) duplicate = true;
    seen.add(key);
    if (!Object.hasOwn(rules, key)) unknown = true;
  }
  const profile: string[] = [];
  for (const [key, valid] of Object.entries(rules)) {
    if (!values.has(key)) continue;
    const entries = values.getAll(key);
    profile.push(`${key}:${entries.length === 1 && valid(entries[0]) ? "valid" : "invalid"}`);
  }
  if (unknown) profile.push("unknown");
  const fail = (reason: OzonReason): OzonArrival => ({ allowed: false, route: `${card ? "card" : "search"}:${route}`, reason, parameters: profile.join(",") || "none" });
  if (current.username || current.password) return fail("credentials");
  if (current.hash) return fail("fragment");
  if (duplicate) return fail("duplicate_parameter");
  if (unknown) return fail("unknown_parameter");
  if (card) {
    if (current.pathname !== requested.pathname) return fail("card_changed");
    const sh = values.get("sh");
    if (!sh || !rules.sh(sh)) return fail("invalid_value");
    const clean = new URL(current.href);
    clean.searchParams.delete("sh");
    if (clean.href !== requested.href) return fail("card_changed");
    return { allowed: true };
  }
  if (!["search", "category_one", "category_two"].includes(route) || requested.pathname !== "/search/") return fail("unexpected_path");
  if (requested.searchParams.get("page") !== "1") return fail("page_changed");
  if (!values.has("text")) return fail("text_missing");
  if (!requested.searchParams.get("text") || !rules.text(values.get("text")!)) return fail("text_changed");
  if (values.has("page") && !rules.page(values.get("page")!)) return fail("page_changed");
  for (const [key, value] of values) if (!rules[key](value)) return fail("invalid_value");
  const servicePair = (!values.has("__rr") && !values.has("abt_att")) || (values.has("__rr") && values.has("abt_att"));
  let allowed: string[];
  if (route === "search") {
    if (values.has("brand") || values.has("brand_was_predicted") || values.has("deny_category_prediction")) {
      if (!["from_global", "brand_was_predicted", "deny_category_prediction", "brand"].every(key => values.has(key))) return fail("required_flag");
      if (!containsOzonBrand(requested.searchParams.get("text")!, input.ozonBrand)) return fail("incompatible_parameters");
      allowed = ["text", "from_global", "brand_was_predicted", "deny_category_prediction", "brand"];
    } else if (values.has("from_global")) {
      allowed = ["text", "from_global", "__rr"];
    } else {
      if (!values.has("page")) return fail("required_flag");
      if (!servicePair) return fail("incompatible_parameters");
      allowed = ["text", "page", "__rr", "abt_att"];
    }
  } else {
    if (!values.has("category_was_predicted") || !values.has("deny_category_prediction") || (route === "category_two" && !values.has("brand_was_predicted"))) return fail("required_flag");
    allowed = ["text", "category_was_predicted", "deny_category_prediction"];
    if (route === "category_two") {
      if (!servicePair) return fail("incompatible_parameters");
      allowed.push("brand_was_predicted", "__rr", "abt_att");
    }
  }
  if ([...values.keys()].some(key => !allowed.includes(key))) return fail("incompatible_parameters");
  return { allowed: true };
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
  return false;
}

function protocol(tool: Tool, required: string[], binding?: BrowserBinding, initialGeneration?: string) {
  let operation = "none";
  let requirement = "get_server_version";
  let failureCode: string | undefined;
  let failureOperation: string | undefined;
  let creationReported = false;
  let generation = binding?.generation ?? initialGeneration;
  let grants: string[] | undefined;
  let release: RecordValue | undefined = binding?.release;
  const diagnostics: BrowserFailure["diagnostics"] = [];
  const diagnostic = (source: "call" | "response" | "guard", cause: string) => {
    diagnostics.push({ field: "browser_diagnostic", value: `${source}:${operation}:${cause}` });
  };
  const reject = (reason: StopReason, cause: FailureCause, source: "call" | "response" | "guard" = "guard"): never => {
    diagnostic(source, cause);
    return stop(reason);
  };
  const available = (name: string) => typeof tool[toolName(name)] === "function" && grants?.includes(toolName(name));
  async function call(name: string, args: RecordValue = {}) {
    requirement = name;
    if (typeof tool[toolName(name)] !== "function") reject("unsupported", "missing_function");
    if (grants && !available(name)) reject("permission_lost", "missing_grant");
    operation = name;
    let result: unknown;
    try { result = await tool[toolName(name)]({ ...args, ...(generation ? { browserGeneration: generation } : {}) }); }
    catch (error) { if (error instanceof Error && error.name === "AbortError") reject("cancelled", "cancelled", "call"); reject("uncertain_outcome", "exception", "call"); }
    if (!object(result) || !object(result.details) || !object(result.details.structuredContent)) reject("unsupported", "malformed_response", "response");
    const data = result.details.structuredContent;
    if (name === "new_page") creationReported = validCreatedPage(data.createdPage);
    if (result.hasError === true || result.isError === true || result.details.isError === true || data.errorCode !== undefined) {
      failureCode = typeof data.errorCode === "string" && Object.hasOwn(safeErrorCodes, data.errorCode) ? data.errorCode : "unknown";
      failureOperation = name;
      let cause = failureCode;
      if (failureCode === "unknown") cause = data.errorCode === undefined ? "missing_code" : "unknown_code";
      diagnostic("response", cause);
      if (object(data.diagnostic) && data.diagnostic.stage !== undefined) {
        const stage = data.diagnostic.stage;
        diagnostics.push({ field: "browser_stage", value: typeof stage === "string" && Object.hasOwn(safeStages, stage) ? stage : "unknown" });
      }
    }
    const meta = data.agentBrowser;
    if (!object(meta) || typeof meta.generation !== "string" || !meta.generation || meta.structured !== true) reject("unsupported", "malformed_response", "response");
    if (generation && generation !== meta.generation) reject("generation_changed", "generation_changed");
    if (data.reconnected === true) reject("generation_changed", "reconnected");
    generation = meta.generation;
    if (!Array.isArray(meta.tools) || !meta.tools.every(name => typeof name === "string")) reject("permission_lost", "invalid_grants");
    grants = meta.tools as string[];
    const missing = required.find(name => !available(name));
    if (missing) {
      requirement = missing;
      // Подготовленный путь сохраняет явный отказ даже при неполном снимке прав
      if (binding && (failureCode === "PERMISSION_DENIED" || failureCode === "CANCELLED")) {
        diagnostic("guard", typeof tool[toolName(missing)] !== "function" ? "missing_function" : "missing_grant");
        stop(failureCode === "PERMISSION_DENIED" ? "denied" : "cancelled");
      }
      reject("permission_lost", typeof tool[toolName(missing)] !== "function" ? "missing_function" : "missing_grant");
    }
    if (failureCode !== undefined) {
      if (failureCode === "PERMISSION_DENIED") stop("denied");
      if (failureCode === "CANCELLED") stop("cancelled");
      stop("uncertain_outcome");
    }
    return { data, raw: result.details.rawContent };
  }
  async function version(preparing = false) {
    const { data } = await call("get_server_version");
    if (
      typeof data.upstreamVersion !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(data.upstreamVersion) ||
      typeof data.sourceCommit !== "string" || !/^[a-fA-F0-9]{40}$/.test(data.sourceCommit) ||
      data.pluginVersion !== `${data.upstreamVersion}-y.${data.sourceCommit.slice(0, 7)}` || data.buildKind !== "release" ||
      ((preparing || binding) && !/^1\.17\./.test(data.upstreamVersion))
    ) reject("unsupported", "invalid_release");
    if (release && releaseKeys.some(key => release![key] !== data[key])) reject("unsupported", "release_changed");
    release = Object.fromEntries(releaseKeys.map(key => [key, data[key]]));
    return data;
  }
  async function mine() {
    const { data } = await call("list_pages", { ownership: "mine" });
    if (data.pages === undefined) return [];
    if (!Array.isArray(data.pages)) reject("unsupported", "malformed_response", "response");
    return data.pages;
  }
  return {
    call, version, mine, reject, diagnostics,
    get generation() { return generation; },
    get binding(): BrowserBinding { return { generation: generation!, release: release as Record<string, string> }; },
    get operation() { return operation; },
    get requirement() { return requirement; },
    get failureCode() { return failureCode; },
    get failureOperation() { return failureOperation; },
    get creationReported() { return creationReported; },
    extraction() { operation = "evaluate_script"; requirement = operation; },
  };
}
function browserRequirement(requirement: string) {
  return {
    field: "browser_requirement",
    value: `${requirement}: нужен совместимый нативный плагин со structuredContent, текущими grants и browserGeneration; JavaScript требует права evaluate_script и явного pageId`,
  };
}
const allOperations = ["get_server_version", "list_pages", "take_snapshot", "evaluate_script", "new_page", "close_page"];
export async function checkBrowser(tool: Tool, binding?: BrowserBinding): Promise<BrowserBinding | BrowserFailure> {
  const p = protocol(tool, binding ? allOperations : ["get_server_version"], binding);
  try {
    const data = await p.version(true);
    if (binding) {
      if (!object(data.agentBrowser) || data.agentBrowser.background !== true) p.reject("unsupported", "malformed_response", "response");
      await p.mine();
    }
    return p.binding;
  } catch (error) {
    // Без адреса магазина свидетельство не получает фиктивный URL
    const reason = error instanceof Stop ? error.reason : "uncertain_outcome";
    if (reason === "unsupported" || reason === "permission_lost") p.diagnostics.push(browserRequirement(p.requirement));
    if (p.failureCode === "PERMISSION_DENIED") return { status: "stopped", reason: "denied", diagnostics: p.diagnostics };
    if (p.failureCode === "CANCELLED") return { status: "stopped", reason: "cancelled", diagnostics: p.diagnostics };
    return { status: "stopped", reason, diagnostics: p.diagnostics };
  }
}
export async function readPage<T extends PageData>(tool: Tool, input: PageRead<T>, binding?: BrowserBinding): Promise<PageResult<T>> {
  const p = protocol(tool, ["get_server_version", "list_pages", "take_snapshot", "evaluate_script", ...(!input.identity ? ["new_page", "close_page"] : [])], binding, input.identity?.browserGeneration);
  const { call, version, mine, reject, diagnostics } = p;
  let evidenceUrl = "";
  try {
    const url = readAddress(input);
    if (!url || typeof input.extractor !== "string" || !input.extractor.trim() || input.extractor.length > 100_000 || typeof input.decode !== "function") reject("unsupported", "invalid_request");
    evidenceUrl = `${url.origin}${url.pathname}${url.search}`;
    const request = { ...input, identity: input.identity ? { ...input.identity } : undefined };
    let identity = request.identity;
    if (identity && identity.origin !== url.origin) reject("origin_changed", "origin_changed");
    function arrivalAllowed(current: URL): boolean {
      if (input.source !== "ozon") return firstArrival(input, url!, current);
      const arrival = ozonArrival(input, url!, current);
      if (arrival.allowed) return true;
      diagnostics.push(
        { field: "ozon_route", value: arrival.route },
        { field: "ozon_reason", value: arrival.reason },
        { field: "ozon_parameters", value: arrival.parameters },
      );
      return false;
    }
    let firstOzonHref: string | undefined;
    function pinOzonBrand(current: URL) {
      if (input.source !== "ozon" || input.operation !== "search") return;
      if (current.searchParams.has("brand")) {
        if (firstOzonHref !== undefined && current.href !== firstOzonHref) reject("uncertain_outcome", "href_changed");
        acceptedHref = current.href;
      }
      firstOzonHref ??= current.href;
    }
    function verify(pages: unknown[]) {
      if (!identity) reject("target_lost", "target_lost");
      const matches = pages.filter(page => object(page) && page.targetId === identity!.targetId);
      if (matches.length !== 1 || !object(matches[0]) || matches[0].id !== identity.pageId) reject("target_lost", "target_lost");
      const page = matches[0];
      if (!object(page.ownership) || page.ownership.state !== "self") reject("ownership_lost", "ownership_lost");
      if (typeof page.url !== "string") reject("origin_changed", "origin_changed");
      let current: URL;
      try { current = new URL(page.url); } catch { return reject("origin_changed", "origin_changed"); }
      if (current.origin !== identity.origin) reject("origin_changed", "origin_changed");
      if (acceptedHref ? current.href !== acceptedHref : !arrivalAllowed(current)) reject("uncertain_outcome", acceptedHref ? "href_changed" : "first_url_rejected");
      pinOzonBrand(current);
      // Точный DNS-поиск фиксируется уже по первому наблюдению, до корня снимка
      if (input.source === "dns" && input.operation === "search" && input.exactModel !== undefined) acceptedHref = current.href;
      if (page.dialog !== undefined && page.dialog !== null) reject("uncertain_outcome", "dialog");
    }
    const pausedDocument = pausedDocuments.get(input);
    let documentId = pausedDocument?.documentId;
    let acceptedHref = pausedDocument?.href;
    async function documentGuard() {
      verify(await mine());
      const { data } = await call("take_snapshot", { pageId: identity!.pageId });
      const root = data.snapshot;
      if (!object(root) || root.role !== "RootWebArea" || typeof root.id !== "string" || !root.id || typeof root.url !== "string") reject("unsupported", "malformed_response", "response");
      let snapshotUrl: URL;
      try { snapshotUrl = new URL(root.url); } catch { return reject("uncertain_outcome", "snapshot_url_mismatch"); }
      if (snapshotUrl.origin !== identity!.origin) reject("origin_changed", "origin_changed");
      if (acceptedHref ? snapshotUrl.href !== acceptedHref : !arrivalAllowed(snapshotUrl)) reject("uncertain_outcome", "snapshot_url_mismatch");
      pinOzonBrand(snapshotUrl);
      if (documentId !== undefined && root.id !== documentId) reject("uncertain_outcome", "document_changed");
      documentId = root.id;
      acceptedHref = snapshotUrl.href;
      const pending = [root];
      while (pending.length) {
        const node = pending.pop()!;
        if (node.role === "dialog" || node.role === "alertdialog") reject("uncertain_outcome", "dialog");
        if (node !== root && ["RootWebArea", "Iframe", "iframe"].includes(String(node.role))) continue;
        if (Array.isArray(node.children)) for (const child of node.children) if (object(child)) pending.push(child);
      }
      verify(await mine());
    }
    const initialVersion = await version();
    const pages = await mine();
    if (identity) verify(pages);
    else {
      if (!object(initialVersion.agentBrowser) || initialVersion.agentBrowser.background !== true) reject("unsupported", "malformed_response", "response");
      const { data } = await call("new_page", { url: url.href, timeout: 15_000 });
      const created = data.createdPage;
      if (!validCreatedPage(created)) reject("target_lost", "target_lost");
      if (pages.some(page => object(page) && (page.id === created.id || page.targetId === created.targetId))) reject("target_lost", "target_lost");
      identity = { targetId: created.targetId, pageId: created.id, browserGeneration: p.generation!, origin: url.origin };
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
    // Проверки после evaluate не меняют источник ошибки извлечения
    p.extraction();
    if (matches.length !== 1 || matches[0][1].length > 1024 * 1024) reject("unsupported", "extraction_failed", "response");
    let payload: unknown;
    try { payload = JSON.parse(matches[0][1]); } catch { return reject("unsupported", "extraction_failed", "response"); }
    if (!object(payload) || payload.origin !== identity.origin) reject("origin_changed", "origin_changed");
    const checkedAt = new Date().toISOString();
    if (payload.status === "captcha" || payload.status === "login") {
      const pausedRequest = { ...request, identity };
      pausedDocuments.set(pausedRequest, { documentId: documentId!, href: acceptedHref! });
      return { status: "paused", paused: { identity, request: pausedRequest, reason: payload.status, checkedAt, evidence: [] } };
    }
    if (payload.status === "dialog") reject("uncertain_outcome", "dialog");
    if (payload.status !== "ok") reject("unsupported", "extraction_failed", "response");
    let data: T;
    try { data = fields(request.decode(fields(payload.data))) as T; }
    catch (error) { return reject(error instanceof Stop ? error.reason : "uncertain_outcome", "decode_failed"); }
    if (!object(data) || typeof data.status !== "string" || !["ok", "candidates", "empty", "blocked", "manual_check", "unrecognized", "technical_error", "confirmed", "not_found", "unavailable", "mismatch"].includes(data.status)) reject("unsupported", "decode_failed");
    if (temporary.get(tool)?.has(identityKey(identity))) {
      verify(await mine());
      await call("close_page", { pageId: identity.pageId });
      temporary.get(tool)!.delete(identityKey(identity));
    }
    return { status: "ok", data, identity, checkedAt, url: acceptedHref };
  } catch (error) {
    const reason = error instanceof Stop ? error.reason : "uncertain_outcome";
    const { operation, requirement, failureCode, failureOperation, creationReported } = p;
    if (operation === "new_page") diagnostics.push({ field: "browser_created", value: creationReported ? "reported" : "unknown" });
    const evidence = [];
    if (evidenceUrl && (reason === "unsupported" || reason === "permission_lost")) evidence.push({
      ...browserRequirement(requirement),
      url: evidenceUrl,
      checkedAt: new Date().toISOString(),
    });
    if (evidenceUrl && (failureCode !== undefined || reason === "uncertain_outcome" || reason === "denied")) evidence.push({
      field: "browser_operation", value: `${failureOperation ?? operation}: ${failureCode ?? reason}`, url: evidenceUrl, checkedAt: new Date().toISOString(),
    });
    if (evidenceUrl) {
      const checkedAt = new Date().toISOString();
      for (const item of diagnostics) evidence.push({ ...item, url: evidenceUrl, checkedAt });
    }
    return { status: "stopped", reason, evidence };
  }
}

export async function resumePage(tool: Tool, paused: PausedPage, binding?: BrowserBinding): Promise<PageResult> {
  const request = { ...paused.request, identity: { ...paused.identity } };
  const documentId = pausedDocuments.get(paused.request);
  if (!documentId) return { status: "stopped", reason: "uncertain_outcome", evidence: [] };
  pausedDocuments.set(request, documentId);
  return readPage(tool, request, binding);
}
