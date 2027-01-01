import type { PageOperation, PublicRead, ReadResult } from "./types.ts";

// Пути и параметры чтения не дают превратить транспорт в произвольный HTTP-клиент
export function readAddress(request: PageOperation & { url: string }): URL | null {
  try {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.username || url.password || url.port || /[\\\x00-\x20]/.test(request.url)) return null;
    if (url.hash) {
      if (!["usb_if", "thunderbolt"].includes(request.source) || !/^#model=[A-Za-z0-9%+._-]{1,240}$/.test(url.hash)) return null;
      const model = decodeURIComponent(url.hash.slice(7));
      if (!/^[\p{L}\p{N}][\p{L}\p{N} .+_/-]{0,79}$/u.test(model) || model !== model.normalize("NFKC") || model !== model.trim()) return null;
    }
    let allowed: Record<string, RegExp> = {};
    const query = /^[^\x00-\x1f\x7f]{1,200}$/;
    const id = /^[A-Za-z0-9_-]{1,100}$/;
    const page = /^[12]$/;
    if (request.source === "ozon") {
      if (url.hostname !== "www.ozon.ru") return null;
      if (url.pathname === "/api/composer-api.bx/page/json/v2") {
        const values = [...url.searchParams];
        const inner = url.searchParams.get("url");
        if (values.length !== 1 || !inner || !inner.startsWith("/") || inner.startsWith("//") || inner.includes("#")) return null;
        const innerUrl = new URL(inner, url.origin);
        if (innerUrl.origin !== url.origin || innerUrl.pathname.startsWith("/api/")) return null;
        if (!readAddress({ ...request, url: innerUrl.href })) return null;
        return url;
      }
      if (request.operation === "search" && url.pathname === "/search/") allowed = { text: query, page };
      else if (request.operation === "card" && /^\/product\/[a-zA-Z0-9_-]*\d+\/$/.test(url.pathname)) allowed = { seller: id, oos_search: /^false$/ };
      else return null;
    } else if (request.source === "yandex_market") {
      if (url.hostname !== "market.yandex.ru") return null;
      if (request.operation === "search" && url.pathname === "/search") allowed = { text: query, page, hid: /^\d{1,20}$/ };
      else if (request.operation === "card" && /^\/(?:product--[\p{L}\p{N}_-]{1,200}\/\d{1,20}|(?:card|product)\/[\p{L}\p{N}_-]{1,200}\/\d{1,20}|product\/\d{1,20})\/?$/u.test(decodeURIComponent(url.pathname))) allowed = { sku: id, uniqueId: id, offerid: id, wareId: id, "do-waremd5": /^[A-Za-z0-9_-]{22}$/, nid: /^\d{1,20}$/ };
      else return null;
    } else if (request.source === "dns") {
      if (url.hostname !== "www.dns-shop.ru") return null;
      if (request.operation === "search" && url.pathname === "/search/") allowed = { q: query, p: page };
      else if (["card", "dns_details"].includes(request.operation) && /^\/product\/(?:[a-fA-F0-9]{16}|[a-fA-F0-9-]{8,64}\/[a-zA-Z0-9_-]+)\/$/.test(url.pathname)) allowed = {};
      else return null;
    } else if (request.source === "usb_if") {
      if (url.hostname !== "www.usb.org" || request.operation !== "certification" || !/^\/(?:products|single-product\/\d+)\/?$/.test(url.pathname)) return null;
      allowed = { search: query };
    } else if (request.source === "thunderbolt") {
      if (url.hostname !== "www.thunderbolttechnology.net" || request.operation !== "certification" || !/^\/(?:products\/certified-cables|product\/[a-zA-Z0-9_-]+)\/?$/.test(url.pathname)) return null;
      allowed = { tid: /^3$/ };
    } else return null;
    const seen = new Set<string>();
    for (const [key, value] of url.searchParams) {
      if (seen.has(key) || !allowed[key]?.test(value)) return null;
      seen.add(key);
    }
    if (request.source === "yandex_market") {
      const offers = ["wareId", "offerid", "do-waremd5"].flatMap(key => url.searchParams.getAll(key));
      if (offers.some(value => value !== offers[0])) return null;
    }
    return url;
  } catch { return null; }
}

export async function readPublic(request: PublicRead): Promise<ReadResult> {
  const url = String(request.source) === "dns" ? null : readAddress(request);
  if (!url) return { status: "blocked", reason: "invalid_request" };
  url.hash = "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(url.href, { method: "GET", credentials: "omit", redirect: "manual", signal: controller.signal });
    const failure = async (reason: string): Promise<ReadResult> => {
      await response.body?.cancel();
      return { status: "blocked", reason };
    };
    if (response.status >= 300 && response.status < 400) {
      let renderRequired = false;
      const location = response.headers.get("location");
      if (response.status === 307 && request.source === "ozon" && request.operation === "search" && url.pathname === "/api/composer-api.bx/page/json/v2" && location && (!response.url || response.url === url.href)) {
        try {
          const next = new URL(location, url);
          const entries = [...next.searchParams];
          renderRequired = next.origin === url.origin && !next.username && !next.password && !next.hash && next.pathname === url.pathname && entries.length === 2 && next.searchParams.getAll("url").length === 1 && next.searchParams.get("url") === url.searchParams.get("url") && next.searchParams.getAll("__rr").length === 1 && next.searchParams.get("__rr") === "1";
        } catch {}
      }
      return await failure(renderRequired ? "composer_render_required" : "redirect");
    }
    if (response.url && response.url !== url.href) return await failure("redirect");
    if (!response.ok) return await failure(`http_${response.status}`);
    const maxBytes = 8 * 1024 * 1024;
    if (Number(response.headers.get("content-length")) > maxBytes) return await failure("too_large");
    reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = "";
    if (reader) while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return { status: "blocked", reason: "too_large" };
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    return { status: "ok", body, url: url.href, checkedAt: new Date().toISOString() };
  } catch {
    return { status: "technical_error", reason: "request_failed" };
  } finally {
    clearTimeout(timer);
    reader?.releaseLock();
  }
}
