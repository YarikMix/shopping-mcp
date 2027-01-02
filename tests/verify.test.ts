import { expect, test } from "bun:test";
import type { Offer, Query, RegistryProof, ShoppingIO, PageRead, PageData, Tool } from "../src/types.ts";
import { readPage } from "../src/browser.ts";

// Проверяем границу загрузки новых модулей до предметных ожиданий
expect(await Bun.file(new URL("../src/verify.ts", import.meta.url)).exists(), "Нужен модуль проверки условий").toBe(true);
expect(await Bun.file(new URL("../src/registry.ts", import.meta.url)).exists(), "Нужен модуль реестров").toBe(true);
const verifyModule = await import("../src/verify.ts");
const registryModule = await import("../src/registry.ts");
const { verify, verifyProduct } = verifyModule;
const { lookupCertification } = registryModule;
const offer = (patch: Partial<Offer> = {}): Offer => ({ source: "ozon", url: "https://www.ozon.ru/product/cable-123/", title: "Acme C20", productId: "123", sku: "123", model: "C20", manufacturer: "Acme", article: "C20", variant: "20 cm", sellerId: "s", offerId: "o", city: "Москва", priceKopecks: 10000, conditionalPrice: null, feeKopecks: 0, inStock: true, orderable: true, checkedAt: "2027-01-01T00:00:00Z", evidence: [], variantDetails: { lengthMm: 200, speedGbps: 40, connectors: ["usb_c_male", "usb_c_male"], usb4: true, evidence: [] }, ...patch });
const query: Query = { text: "кабель", city: "Москва", requirements: [], variantRequirements: { lengthMm: { min: 200, max: 250 }, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"], certification: "either" } };
const proof = (patch: Partial<Extract<RegistryProof, { registry: unknown }>> = {}): RegistryProof => ({ status: "confirmed", registry: "usb_if", url: "https://www.usb.org/single-product/42", resultId: "42", searchKey: "c20", manufacturer: "Acme", model: "C20", article: "C20", lengthMm: 200, usb4: true, speedGbps: 40, evidence: [], ...patch });

for (const [lengthMm, expected] of [[190, "rejected"], [200, "confirmed"], [250, "confirmed"], [260, "rejected"]] as const) test(`граница длины ${lengthMm}`, () => {
  const card = offer({ variantDetails: { ...offer().variantDetails!, lengthMm } });
  expect(verify(query, card, card, proof({ lengthMm })).status).toBe(expected);
});
test("отвергает удлинитель по гнезду, а не названию", () => {
  const card = offer({ model: "UU10", article: "UU10", title: "TUBON UU10", variantDetails: { ...offer().variantDetails!, connectors: ["usb_c_male", "usb_c_female"] } });
  const result = verify(query, card, card, proof({ model: "UU10", article: "UU10", searchKey: "uu10" }));
  expect(result.status).toBe("rejected");
  expect(result.reasons).toEqual(["Не подходит: разъёмы"]);
});
test("различает отрицание и неизвестные USB4 и скорость", () => {
  for (const patch of [{ speedGbps: 20 }, { usb4: false }]) {
    const card = offer({ variantDetails: { ...offer().variantDetails!, ...patch } });
    expect(verify(query, card, card, proof()).status).toBe("rejected");
  }
  const card = offer({ variantDetails: { ...offer().variantDetails!, speedGbps: null } });
  expect(verify(query, card, card, proof()).status).toBe("insufficient_data");
});
test("сертификат соседней модели, марки и длины не подходит", () => {
  for (const patch of [{ model: "C21" }, { manufacturer: "Other" }, { lengthMm: 250 }]) expect(verify(query, offer(), offer(), proof(patch)).status).toBe("rejected");
});
test("Intel не заменяет USB-IF и запись требует доказуемой ссылки", () => {
  const intel = proof({ registry: "thunderbolt", url: "https://www.thunderbolttechnology.net/product/c20", resultId: "c20" });
  expect(verify(query, offer(), offer(), intel).status).toBe("confirmed");
  expect(verify({ ...query, variantRequirements: { certification: "usb_if" } }, offer(), offer(), intel).status).toBe("insufficient_data");
  expect(verify(query, offer(), offer(), proof({ url: "https://www.usb.org/products", resultId: null })).status).toBe("insufficient_data");
});
test("отказ реестра не означает отсутствие сертификата", () => {
  expect(verify(query, offer(), offer(), proof({ status: "unavailable" })).status).toBe("insufficient_data");
  expect(verify(query, offer(), offer(), proof({ status: "not_found" })).status).toBe("insufficient_data");
  expect(verify(query, offer(), offer(), proof({ status: "mismatch" })).status).toBe("rejected");
});
test("обычный товар не наследует требования USB", () => {
  const card = offer({ variantDetails: undefined });
  expect(verify({ text: "кружка", city: "Москва", requirements: [] }, card, card, null).status).toBe("confirmed");
});
test("не переносит продавца и город, свежая цена сохраняется", () => {
  expect(verify(query, offer(), offer({ sellerId: "other" }), proof()).status).toBe("insufficient_data");
  expect(verify(query, offer(), offer({ url: "https://www.ozon.ru/product/cable-456/" }), proof()).status).toBe("insufficient_data");
  expect(verify(query, offer(), offer({ city: "Казань" }), proof()).status).toBe("rejected");
  const result = verify(query, offer(), offer({ priceKopecks: 12000 }), proof());
  expect(result.priceChanged).toBe(true);
  expect(result.offer.priceKopecks).toBe(12000);
});
test("нормализует единицы доказательств и проверяет обычные свойства", () => {
  const card = offer({ variantDetails: undefined, evidence: [{ field: "length", value: "0,2 м", url: offer().url, checkedAt: offer().checkedAt }, { field: "color", value: "Чёрный", url: offer().url, checkedAt: offer().checkedAt }] });
  expect(verify({ text: "кабель", city: "Москва", requirements: [{ field: "color", value: "чёрный" }], variantRequirements: { lengthMm: { min: 200, max: 250 } } }, card, card, null).status).toBe("confirmed");
  expect(verify({ text: "кабель", city: "Москва", requirements: [{ field: "color", value: "белый" }] }, card, card, null).status).toBe("rejected");
});

test("обязательные поля модели читаются из карточки, единицы сравниваются по величине", () => {
  const card = offer({ evidence: [{ field: "length", value: "0,2 м", url: offer().url, checkedAt: offer().checkedAt }] });
  expect(verify({ text: "кабель", city: "Москва", requirements: [{ field: "model", value: "c20" }, { field: "length", value: "20 cm" }] }, card, card, null).status).toBe("confirmed");
});
test("ID записи Intel обязан совпадать со ссылкой", () => {
  expect(verify(query, offer(), offer(), proof({ registry: "thunderbolt", url: "https://www.thunderbolttechnology.net/product/c20", resultId: "other" })).status).toBe("insufficient_data");
});
test("противоречивый сертификат по скорости не подтверждает запрос", () => {
  expect(verify(query, offer(), offer(), proof({ speedGbps: 20 })).status).toBe("rejected");
});
test("проверяет собственное название модели независимо от выдачи", () => {
  const status = (model: string, title: string) => {
    const card = offer({ title, model: null, manufacturer: null, article: null });
    return verify({ text: model, city: "Москва", requirements: [], selection: { kind: "product", models: [model] } }, card, card, null).status;
  };
  expect(status("Polaris PTB 2610GL", "Блендер POLARIS PTB-2610GL")).toBe("confirmed");
  expect(status("Polaris PTB 2610GL", "Блендер Polaris PTB 2630GL")).toBe("rejected");
  expect(status("Polaris PTB 2610GL", "Блендер Polaris PTB 2610GLX")).not.toBe("confirmed");
  expect(status("Polaris PTB 2610GL", "Блендер")).toBe("insufficient_data");
  expect(status("Ninja BN750EU", "Сменные лезвия для Ninja BN750EU")).toBe("rejected");
  expect(status("Ninja BN750EU", "Ninja BN750EU сменные лезвия")).toBe("rejected");
  expect(status("Ninja BN750EU", "NINJA BN-750EU сменные лезвия")).toBe("rejected");
  const accessory = offer({ title: "Ninja BN750EU сменные лезвия", model: null, manufacturer: null, article: null });
  expect(verify({ text: "лезвия", city: "Москва", requirements: [], selection: { kind: "accessory", models: [] } }, accessory, accessory, null).status).toBe("confirmed");
  expect(status("Ninja BN750EU", "Блендер Ninja BN750EU с ножом")).toBe("confirmed");
});
test("не переносит модель из выдачи и длину из неоднозначного заголовка", () => {
  const listing = offer({ title: "Acme C20" });
  const card = offer({ title: "Кабель", model: null, manufacturer: null, article: null });
  expect(verify({ text: "Acme C20", city: "Москва", requirements: [], selection: { kind: "product", models: ["Acme C20"] } }, listing, card, null).status).toBe("insufficient_data");
  const ambiguous = offer({ title: "USB4 20 см или 1 м", variantDetails: undefined, evidence: [] });
  expect(verify({ ...query, variantRequirements: { lengthMm: { min: 200, max: 250 } } }, ambiguous, ambiguous, null).status).not.toBe("confirmed");
});
for (const [model, title] of [
  ["Acme AX100", "Acme AX100, серый"],
  ["Polaris PTB 2610GL", "Блендер Polaris PTB 2610GL, 2800Вт, сенсорное управление"],
]) test(`подтверждает собственную модель перед запятой: ${title}`, () => {
  const card = offer({ title, model: null, manufacturer: null, article: null });
  expect(verify({ text: model, city: "Москва", requirements: [], selection: { kind: "product", models: [model] } }, card, card, null).status).toBe("confirmed");
});
for (const title of ["Для Acme AX100", "For Acme AX100", "Совместимо с Acme AX100"]) test(`не подтверждает начальную совместимость: ${title}`, () => {
  const card = offer({ title, model: null, manufacturer: null, article: null });
  expect(verify({ text: "Acme AX100", city: "Москва", requirements: [], selection: { kind: "product", models: ["Acme AX100"] } }, card, card, null).status).not.toBe("confirmed");
});
for (const title of ["Блендер Example BX200", "Блендер Example AX100"]) test(`собственная модель другого производителя конфликтует с полями: ${title}`, () => {
  const card = offer({ title, manufacturer: "Acme", model: "AX100", article: null });
  expect(verify({ text: "Acme AX100", city: "Москва", requirements: [], selection: { kind: "product", models: ["Acme AX100"] } }, card, card, null).status).not.toBe("confirmed");
});
test("полное собственное название многословного производителя достаточно без его отдельного поля", () => {
  const card = offer({ title: "Блендер Example Labs AX100", manufacturer: null, model: "AX100", article: null });
  const q: Query = { text: "Example Labs AX100", city: "Москва", requirements: [], selection: { kind: "product", models: ["Example Labs AX100"] } };
  expect(verify(q, card, card, null).status).toBe("confirmed");
  const conflicting = offer({ ...card, model: "AX101" });
  expect(verify(q, conflicting, conflicting, null).status).not.toBe("confirmed");
});
const technicalEvidence = (values: [string, string][], url = offer().url) => values.map(([field, value]) => ({ field, value, url, checkedAt: offer().checkedAt }));
const sourceUrls = { dns: "https://www.dns-shop.ru/product/0123456789abcdef/", ozon: "https://www.ozon.ru/product/cable-123/", yandex_market: "https://market.yandex.ru/product/123" };
const cardShapes: [Offer["source"], [string, string][]][] = [
  ["dns", [["Длина кабеля", "0,2 м"], ["Стандарт USB", "USB 4.0"], ["Скорость передачи данных", "40 Гбит/с"], ["Разъем 1", "USB Type-C штекер"], ["Разъем 2", "USB Type-C штекер"]]],
  ["ozon", [["variant", "20 cm"], ["speedGbps", "40"], ["usb4", "true"], ["connectors", '["usb_c_male","usb_c_male"]']]],
  ["yandex_market", [["Длина", "200 мм"], ["Версия USB", "4.0"], ["Скорость передачи данных", "40000 Мбит/с"], ["Разъёмы", "USB-C штекер / USB-C штекер"]]],
];
for (const [source, values] of cardShapes) {
  test(`${source}: точный кабель подтверждается без готовых variantDetails`, () => {
    const card = offer({ source, url: sourceUrls[source], variantDetails: undefined, evidence: technicalEvidence(values, sourceUrls[source]) });
    const result = verify(query, card, card, proof());
    expect(result.status).toBe("confirmed");
    expect(result.offer.variantDetails?.lengthMm).toBe(200);
    expect(result.offer.variantDetails?.speedGbps).toBe(40);
    expect(result.offer.variantDetails?.usb4).toBe(true);
    expect(result.offer.variantDetails?.connectors).toEqual(["usb_c_male", "usb_c_male"]);
  });
  test(`${source}: удлинитель отклоняется только по структурированному гнезду`, () => {
    const extension = values.map(([field, value]): [string, string] => {
      if (field === "Разъем 2") return [field, "USB Type-C гнездо"];
      if (field === "connectors") return [field, '["usb_c_male","usb_c_female"]'];
      if (field === "Разъёмы") return [field, "USB-C штекер / USB-C гнездо"];
      return [field, value];
    });
    const card = offer({ source, url: sourceUrls[source], variantDetails: undefined, evidence: technicalEvidence(extension, sourceUrls[source]) });
    const result = verify(query, card, card, proof());
    expect(result.status).toBe("rejected");
    expect(result.reasons).toEqual(["Не подходит: разъёмы"]);
  });
}
for (const [source, values] of cardShapes) {
  test(`${source}: lookupCertification сам нормализует сырую карточку`, async () => {
    const card = offer({ source, url: sourceUrls[source], variantDetails: undefined, evidence: technicalEvidence(values, sourceUrls[source]) });
    const result = await lookupCertification(card, ioFor());
    expect(result.status).toBe("confirmed");
    if (!("lengthMm" in result)) throw new Error("Нет записи сертификата");
    expect(result.lengthMm).toBe(200);
    expect(card.variantDetails).toBeUndefined();
  });
  test(`${source}: lookupCertification отвергает сертификат соседней длины без подготовки вызывающим кодом`, async () => {
    const longer = values.map(([field, value]): [string, string] => [field, ["Длина кабеля", "Длина", "variant"].includes(field) ? "25 cm" : value]);
    const card = offer({ source, url: sourceUrls[source], variantDetails: undefined, evidence: technicalEvidence(longer, sourceUrls[source]) });
    expect((await lookupCertification(card, ioFor())).status).toBe("mismatch");
  });
}
test("lookupCertification не подтверждает неизвестную или конфликтующую длину сырой карточки", async () => {
  for (const values of [cardShapes[0][1].filter(([field]) => field !== "Длина кабеля"), [...cardShapes[0][1], ["Длина", "25 cm"] as [string, string]]]) {
    const card = offer({ variantDetails: undefined, evidence: technicalEvidence(values) });
    expect((await lookupCertification(card, ioFor())).status).toBe("unavailable");
  }
});
test("withVariantDetails готовит длину до реестра и не изменяет исходную карточку", async () => {
  expect(typeof verifyModule.withVariantDetails, "Нужен экспорт нормализации характеристик до реестра").toBe("function");
  const original = offer({ variantDetails: undefined, evidence: technicalEvidence(cardShapes[0][1]) });
  const card = verifyModule.withVariantDetails(original);
  expect(card.variantDetails?.lengthMm).toBe(200);
  expect(original.variantDetails).toBeUndefined();
  expect((await lookupCertification(card, ioFor())).status).toBe("confirmed");
});
test("не выводит пол штекера из Type C и характеристики из заголовка", () => {
  const card = offer({ title: "USB4 40 Gbps 20 cm USB-C male male", variantDetails: undefined, evidence: technicalEvidence([["Разъем 1", "Type C"], ["Разъем 2", "USB-C"]]) });
  expect(verify(query, card, card, proof()).status).toBe("insufficient_data");
  expect(typeof verifyModule.withVariantDetails).toBe("function");
  const details = verifyModule.withVariantDetails(card).variantDetails;
  expect(details?.connectors).toBeNull();
  expect(details?.lengthMm).toBeNull();
  expect(details?.speedGbps).toBeNull();
  expect(details?.usb4).toBeNull();
});
test("сохраняет известные значения, конфликт доказательств закрывает подтверждение", () => {
  expect(typeof verifyModule.withVariantDetails).toBe("function");
  expect(verifyModule.withVariantDetails(offer()).variantDetails).toEqual(offer().variantDetails);
  for (const values of [
    [["Длина кабеля", "25 см"]],
    [["Скорость передачи данных", "20 Гбит/с"]],
    [["Стандарт USB", "USB 3.2"]],
    [["Разъем 2", "USB-C гнездо"]],
    [["Длина кабеля", "20 см"], ["Длина", "25 см"]],
  ] as [string, string][][]) {
    const card = offer({ evidence: technicalEvidence(values) });
    expect(verify(query, card, card, proof()).status).not.toBe("confirmed");
    const normalizedCard = verifyModule.withVariantDetails(verifyModule.withVariantDetails(card));
    expect(verify({ ...query, variantRequirements: { lengthMm: { min: 200, max: 250 }, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"] } }, normalizedCard, normalizedCard, null).status).not.toBe("confirmed");
  }
});
const usbRows = [{ name: "Acme C20 USB4 cable 20 cm", device_tid: "42", device_company_view_field: "Acme", global_pass_date: "2026-12-01", field_usb_model_part_number: "C20", speed: "40 Gbps", Device_Features: "USB4", device_marketing_info: "Length 20 cm" }, { name: "Acme C21", device_tid: "43", device_company_view_field: "Acme", field_usb_model_part_number: "C21" }];
type IntelRecord = { id: string; manufacturer: string; length: number };
function ioFor(rows: unknown = usbRows, mode = "ok", intelTitle = "Acme cable C20", intelDescription = "Acme C20 is a 20 cm USB4 cable, 40 Gbps", records?: IntelRecord[]): ShoppingIO {
  return {
    readPublic: async () => { throw new Error("Реестр читается в браузере"); },
    resumePage: async () => { throw new Error("Нет паузы"); },
    readPage: async <T extends PageData>(request: PageRead<T>) => {
      if (mode === "blocked") return { status: "blocked", reason: "denied" };
      const location = new URL(request.url);
      if (mode === "native_wrong_origin") location.href = "https://example.invalid/";
      const cell = (textContent: string) => ({ textContent });
      const link = { textContent: "Acme Thunderbolt cable C20...", getAttribute: () => "/product/c20" };
      const row = { querySelector: (selector: string) => {
        if (selector === ".views-field-title a") return link;
        if (selector === ".views-field-title") return cell("Acme Thunderbolt cable C20...");
        if (selector === ".views-field-field-company-nid") return cell("Acme*");
        if (selector === ".views-field-tid") return cell("Cable");
        return null;
      } };
      const record = records?.find(record => location.pathname === `/product/${record.id}`);
      const document = {
        querySelector: (selector: string) => {
          if (mode === "native_captcha" && selector.includes("iframe[src")) return {};
          if ((records ? !record : location.pathname !== "/product/c20") || mode !== "intel") return null;
          if (selector === "#content h1.pagetitle") return cell(record ? `${record.manufacturer} cable C20` : intelTitle);
          if (selector === "#content .node .field-field-company .field-item") return cell(record?.manufacturer ?? "Acme");
          if (selector === "#content .node .tags .term-3") return cell("Cable");
          if (selector === "#content .node") return {};
          return null;
        },
        querySelectorAll: (selector: string) => {
          if (mode !== "intel" || location.origin !== "https://www.thunderbolttechnology.net") return [];
          if (selector === ".view-content .views-row") return records ? records.map(record => ({ querySelector: (selector: string) => {
            if (selector === ".views-field-title a") return { textContent: `${record.manufacturer} cable C20`, getAttribute: () => `/product/${record.id}` };
            if (selector === ".views-field-field-company-nid") return cell(record.manufacturer);
            if (selector === ".views-field-tid") return cell("Cable");
            return null;
          } })) : [row];
          if (selector === "#content .node p") return [cell(record ? `C20 USB4 cable ${record.length} cm, 40 Gbps` : intelDescription)];
          return [];
        },
      };
      const fetch = async (url: string, options: RequestInit) => {
        expect(url).toBe("https://www.usb.org/vtm-products/v1/all");
        expect(options.method).toBe("GET");
        expect(options.redirect).toBe("error");
        if (mode === "native_drift") location.href = "https://example.invalid/";
        return new Response(JSON.stringify(mode === "intel" ? [] : rows));
      };
      const DOMParser = class { parseFromString(value: string) { return { body: { textContent: value.replace(/<[^>]*>/g, "") } }; } };
      const execute = (script: string) => Function("location", "document", "fetch", "DOMParser", `return (${script})()`)(location, document, fetch, DOMParser);
      if (mode.startsWith("native")) {
        let live = false;
        const names = ["get_server_version", "list_pages", "new_page", "take_snapshot", "evaluate_script", "close_page"];
        const grants = names.map(name => `mcp__chrome_devtools_${name}`);
        const tool: Tool = Object.fromEntries(names.map(name => [`mcp__chrome_devtools_${name}`, async (args: Record<string, unknown>) => {
          const data: Record<string, unknown> = { agentBrowser: { generation: "g", tools: grants, structured: true, background: true } };
          let rawContent: unknown;
          if (name === "get_server_version") Object.assign(data, { upstreamVersion: "1.0.0", pluginVersion: "1.0.0-y.aaaaaaa", sourceCommit: "a".repeat(40), buildKind: "release" });
          if (name === "list_pages") {
            expect(args.ownership).toBe("mine");
            data.pages = live ? [{ id: 1, targetId: "own", url: request.url, ownership: { state: "self" } }] : [];
          }
          if (name === "new_page") { live = true; data.createdPage = { id: 1, targetId: "own" }; }
          if (name === "take_snapshot") data.snapshot = { role: "RootWebArea", id: "doc", url: request.url };
          if (name === "evaluate_script") {
            expect(args.dialogAction).toBe("dismiss");
            const payload = await execute(String(args.function));
            rawContent = [{ type: "text", text: "Script ran on page and returned:\n```json\n" + JSON.stringify(payload) + "\n```" }];
          }
          if (name === "close_page") live = false;
          return { details: { structuredContent: data, rawContent } };
        }]));
        return readPage(tool, request);
      }
      const payload = await execute(request.extractor);
      expect(payload.origin).toBe(location.origin);
      const data = request.decode(payload.data);
      return { status: "ok", data, checkedAt: "2027-01-01T00:00:00Z", identity: { targetId: "own", pageId: 1, browserGeneration: "g", origin: location.origin } };
    },
  };
}
test("явный Intel не подменяется успешным USB-IF", async () => {
  const usb = ioFor();
  const intel = ioFor([], "intel");
  const reads: string[] = [];
  const io: ShoppingIO = { ...usb, readPage: request => {
    reads.push(request.source);
    return (request.source === "thunderbolt" ? intel : usb).readPage(request);
  } };
  const result = await lookupCertification(offer(), io, "thunderbolt");
  expect(result.status).toBe("confirmed");
  expect("registry" in result && result.registry).toBe("thunderbolt");
  expect(reads).toEqual(["thunderbolt", "thunderbolt"]);
});
test("явный USB-IF не обращается к постороннему реестру при отказе", async () => {
  const original = ioFor([], "blocked");
  const reads: string[] = [];
  const result = await lookupCertification(offer(), { ...original, readPage: request => {
    reads.push(request.source);
    return original.readPage(request);
  } }, "usb_if");
  expect(result.status).toBe("unavailable");
  expect("registry" in result && result.registry).toBe("usb_if");
  expect(reads).toEqual(["usb_if"]);
});
test("either сохраняет USB-IF и запасной Intel без третьего аргумента", async () => {
  const usb = await lookupCertification(offer(), ioFor());
  const intel = await lookupCertification(offer(), ioFor([], "intel"));
  expect("registry" in usb && usb.registry).toBe("usb_if");
  expect("registry" in intel && intel.registry).toBe("thunderbolt");
});
test("USB-IF выполняет статический скрипт, фильтрует модель и декодирует точный сертификат", async () => {
  const result = await lookupCertification(offer(), ioFor());
  expect(result.status).toBe("confirmed");
  if (!("registry" in result)) throw new Error("Нет результата");
  expect(result.registry).toBe("usb_if");
  expect(result.resultId).toBe("42");
  expect(result.lengthMm).toBe(200);
  expect(result.speedGbps).toBe(40);
  expect(result.usb4).toBe(true);
  expect(result.url).toBe("https://www.usb.org/single-product/42");
});
test("неизвестные характеристики не выдумываются и отказ не превращается в not_found", async () => {
  const partial = await lookupCertification(offer(), ioFor([{ ...usbRows[0], device_marketing_info: "", name: "C20", speed: "", Device_Features: "" }]));
  expect(partial.status).not.toBe("confirmed");
  expect((await lookupCertification(offer(), ioFor([], "blocked"))).status).toBe("unavailable");
});
test("Intel читает только каталог кабелей и точную запись с длиной", async () => {
  const result = await lookupCertification(offer(), ioFor([], "intel"));
  expect(result.status).toBe("confirmed");
  if (!("registry" in result)) throw new Error("Нет сертификата");
  expect(result.registry).toBe("thunderbolt");
  expect(result.url).toBe("https://www.thunderbolttechnology.net/product/c20");
  expect(result.lengthMm).toBe(200);
});
test("Intel не присваивает сертификат соседней модели по упоминанию в описании", async () => {
  for (const title of ["Acme C21 cable", "Acme C20 / C21 cable", "Acme C21 replacement for C20"]) {
    const result = await lookupCertification(offer(), ioFor([], "intel", title, "Replacement for C20, 20 cm USB4, 40 Gbps"));
    expect(result.status).toBe("unavailable");
  }
});
test("реальное фильтрование транспорта сохраняет запись и очищенные ссылки", async () => {
  const result = await lookupCertification(offer(), ioFor(usbRows, "native"));
  expect(result.status).toBe("confirmed");
  if (!("url" in result)) throw new Error("Нет записи");
  expect(result.url).toBe("https://www.usb.org/single-product/42");
  expect(verify(query, offer(), offer(), result).status).toBe("confirmed");
});
test("смена origin до чтения и после асинхронного ответа останавливает поиск", async () => {
  for (const mode of ["native_wrong_origin", "native_drift"]) expect((await lookupCertification(offer(), ioFor(usbRows, mode))).status).toBe("stopped");
});
test("запись без даты сертификации не подтверждает USB-IF", async () => {
  expect((await lookupCertification(offer(), ioFor([{ ...usbRows[0], global_pass_date: "" }]))).status).toBe("unavailable");
});
test("неподходящая длина или изготовитель записи отмечаются mismatch", async () => {
  for (const patch of [{ device_company_view_field: "Other" }, { name: "C20 cable", device_marketing_info: "Length 25 cm" }]) {
    expect((await lookupCertification(offer(), ioFor([{ ...usbRows[0], ...patch }]))).status).toBe("mismatch");
  }
});
test("капча сохраняет паузу вместо перехода к другому реестру", async () => {
  const result = await lookupCertification(offer(), ioFor(usbRows, "native_captcha"));
  expect(result.status).toBe("paused");
  if (result.status === "paused") expect(result.paused.reason).toBe("captcha");
});
test("Intel пропускает другого изготовителя и проверяет все подходящие длины одной страницы", async () => {
  const base = ioFor([], "intel", undefined, undefined, [{ id: "foreign", manufacturer: "Other", length: 20 }, { id: "long", manufacturer: "Acme", length: 100 }, { id: "short", manufacturer: "Acme", length: 20 }]);
  const reads: string[] = [];
  const result = await lookupCertification(offer(), { ...base, readPage(request) { reads.push(new URL(request.url).pathname); return base.readPage(request); } }, "thunderbolt");
  expect(result.status).toBe("confirmed");
  if ("resultId" in result) expect(result.resultId).toBe("short");
  expect(reads).toEqual(["/products/certified-cables", "/product/long", "/product/short"]);
});
test("Intel запись обязана принадлежать выбранному resultId", async () => {
  const base = ioFor([], "intel");
  const result = await lookupCertification(offer(), { ...base, readPage(request) {
    if (new URL(request.url).pathname === "/product/c20") return base.readPage({ ...request, decode(fields) {
      const changed = structuredClone(fields) as { offers: { url: string; resultId: string }[] };
      for (const row of changed.offers) { row.url = "https://www.thunderbolttechnology.net/product/other"; row.resultId = "other"; }
      return request.decode(changed);
    } });
    return base.readPage(request);
  } }, "thunderbolt");
  expect(result.status).not.toBe("confirmed");
});
for (const status of ["paused", "stopped"] as const) test(`Intel немедленно прерывает кандидатов при ${status}`, async () => {
  const base = ioFor([], "intel", undefined, undefined, [{ id: "one", manufacturer: "Acme", length: 100 }, { id: "two", manufacturer: "Acme", length: 20 }]);
  const reads: string[] = [];
  const result = await lookupCertification(offer(), { ...base, async readPage(request) {
    const path = new URL(request.url).pathname;
    reads.push(path);
    if (path === "/product/one") {
      if (status === "stopped") return { status, reason: "cancelled", evidence: [] };
      return { status, paused: { identity: { targetId: "t", pageId: 1, browserGeneration: "g", origin: "https://www.thunderbolttechnology.net" }, request, reason: "captcha", checkedAt: "2027-01-01T00:00:00Z", evidence: [] } };
    }
    return base.readPage(request);
  } }, "thunderbolt");
  expect(result.status).toBe(status);
  expect(reads).toEqual(["/products/certified-cables", "/product/one"]);
});
test("недоверенная модель не становится кодом или произвольным URL", async () => {
  expect((await lookupCertification(offer({ model: "');fetch('https://evil.invalid')//" }), ioFor())).status).toBe("unavailable");
});

const syrup: Query = {
  text: "сироп Barline Ваниль 375 мл", city: "Москва",
  selection: { kind: "product", models: ["Barline Ваниль"] },
  requirements: [{ field: "вкус", value: "Ваниль" }, { field: "объем", value: "375 мл" }],
  alternatives: { brand: "Barline", category: "сироп", exactText: "сироп Barline Ваниль 375 мл", widerText: "сироп Ваниль", kind: "descriptive", pack: { field: "объем", value: 375, unit: "ml" }, allowPack: true, allowBrand: true },
};
const syrupCard = (patch: Partial<Offer> = {}) => offer({ title: "Barline Сироп Ваниль (Vanilla) 1л", manufacturer: "Barline", model: null, article: null, variant: "1 л", variantDetails: undefined, ...patch });

test("неизвестный город оставляет только наблюдение о доказанной фасовке", () => {
  const listing = syrupCard();
  const observed = verifyProduct(syrup, listing, { ...listing, city: null }, null);
  expect(observed).toMatchObject({ status: "insufficient_data", alternative: { kind: "pack", requested: "375 ml", actual: "1000 ml" }, quantity: { value: 1000, unit: "ml" } });
  expect(observed.reasons.join(" ")).toContain("город");
  expect(observed.alternative?.evidence).toContainEqual({ field: "объем", value: "1000 ml", url: listing.url, checkedAt: listing.checkedAt });
});

test("явная смена идентичности исключает замену, отсутствие оставляет наблюдение", () => {
  const listing = syrupCard();
  for (const patch of [{ sellerId: "other" }, { sku: "other" }, { productId: "other" }, { variant: "other" }, { url: "https://www.ozon.ru/product/other-456/" }, { source: "dns" as const }]) {
    expect(verifyProduct(syrup, listing, { ...listing, ...patch }, null).status).toBe("rejected");
  }
  for (const patch of [{ sellerId: null }, { sku: null, productId: null }]) {
    const card = syrupCard(patch);
    expect(verifyProduct(syrup, card, card, null)).toMatchObject({ status: "insufficient_data", alternative: { kind: "pack" } });
  }
});

for (const source of ["dns", "ozon"] as const) test(`направленное обогащение выдачи сохраняет подтверждение: ${source}`, () => {
  const card = syrupCard({ source, sellerId: source === "dns" ? null : "s", variant: null });
  const listing = { ...card, manufacturer: null, model: null, article: null, offerId: null };
  expect(verifyProduct(syrup, listing, card, null)).toMatchObject({ status: "confirmed", alternative: { kind: "pack" } });
  for (const patch of [{ sku: null }, { productId: null }, { manufacturer: null, article: null }]) {
    const known = syrupCard({ source, sellerId: source === "dns" ? null : "s", article: "known" });
    expect(verifyProduct(syrup, known, { ...known, ...patch }, null).status).not.toBe("confirmed");
  }
});

test("доказанный точный описательный товар не зависит от порядка слов и записи единиц", () => {
  const card = syrupCard({ title: "Barline Сироп Ваниль (Vanilla) 0,375 л", variant: "375 мл" });
  const before = structuredClone(syrup);
  const exact = verifyProduct(syrup, card, card, null);
  expect(exact.status).toBe("confirmed");
  expect(exact.alternative).toBeUndefined();
  expect(exact.quantity).toEqual({ value: 375, unit: "ml" });
  expect(syrup).toEqual(before);
  expect(verify(syrup, card, card, null).status).not.toBe("confirmed");
});

test("классификация карточки не наследует фасовку и бренд из выдачи", () => {
  const listing = syrupCard();
  for (const patch of [{ title: "Rioba Сироп Ваниль 1 л", manufacturer: "Rioba" }, { title: "Barline Сироп Карамель 1 л" }, { title: "Rioba Сироп Ваниль 375 мл", manufacturer: "Barline" }]) {
    const result = verifyProduct(syrup, listing, syrupCard(patch), null);
    expect(result.status).not.toBe("confirmed");
    expect(result.alternative).toBeUndefined();
  }
  for (const patch of [{ city: "Казань" }, { inStock: false }, { orderable: false }]) {
    const card = syrupCard(patch);
    expect(verifyProduct(syrup, card, card, null).status).toBe("rejected");
  }
});

test("доказательства чужой карточки или без времени не подтверждают свойства замены", () => {
  for (const evidence of [
    [{ field: "вкус", value: "Ваниль", url: "https://www.ozon.ru/product/other-456/", checkedAt: offer().checkedAt }],
    [{ field: "вкус", value: "Ваниль", url: offer().url, checkedAt: "" }],
  ]) {
    const card = syrupCard({ title: "Barline Сироп 1 л", evidence });
    expect(verifyProduct(syrup, card, card, null).status).not.toBe("confirmed");
    expect(verifyProduct(syrup, card, card, null).alternative).toBeUndefined();
  }
});

test("обогащённый выбранный объём не может противоречить точному заголовку", () => {
  const listing = syrupCard({ title: "Barline Сироп Ваниль 375 мл", variant: null, manufacturer: null });
  const card = { ...listing, variant: "1 л", evidence: [{ field: "variant", value: "1 л", url: listing.url, checkedAt: listing.checkedAt }] };
  const result = verifyProduct(syrup, listing, card, null);
  expect(result.status).toBe("rejected");
  expect(result.alternative).toBeUndefined();
  expect(result.quantity).toBeUndefined();
  expect(verifyProduct(syrup, listing, { ...card, variant: "0,375 л", evidence: [] }, null).status).toBe("confirmed");
});
test("карточка с отдельным брендом и изготовителем сохраняет точный товар и фасовку", () => {
  for (const [title, variant] of [["Barline Сироп Ваниль 375 мл", "375 мл"], ["Barline Сироп Ваниль 1 л", "1 л"]]) {
    const card = syrupCard({ title, variant, manufacturer: "ООО Фабрика", evidence: technicalEvidence([["Бренд", "Barline"]]) });
    expect(verifyProduct(syrup, card, card, null).status).toBe("confirmed");
    const conflict = { ...card, evidence: technicalEvidence([["Бренд", "Rioba"]]) };
    expect(verifyProduct(syrup, conflict, conflict, null).status).toBe("rejected");
  }
});
test("не подтверждает составной вкус вне словаря", () => {
  const card = syrupCard({ title: "Barline Сироп Ваниль Корица 1 л" });
  const result = verifyProduct(syrup, card, card, null);
  expect(result.status).not.toBe("confirmed");
  expect(result.alternative).toBeUndefined();
});
test("обогащает Ozon замену только её собственными техническими доказательствами", () => {
  const q: Query = { ...query, text: "кабель Acme AX100", selection: { kind: "product", models: ["Acme AX100"] }, alternatives: { kind: "coded", brand: "Acme", category: "кабель", exactText: "кабель Acme AX100", widerText: "кабель Example BX200", replacementModel: "Example BX200", allowPack: false, allowBrand: true } };
  const listing = offer({ title: "Кабель Example BX200", model: null, manufacturer: null, article: null, variant: null, variantDetails: undefined });
  const card = { ...listing, manufacturer: "Example", model: "BX200", article: "BX200", variantDetails: offer().variantDetails };
  const own = proof({ manufacturer: "Example", model: "BX200", article: "BX200" });
  expect(verifyProduct(q, listing, card, own)).toMatchObject({ status: "confirmed", alternative: { kind: "brand" } });
  expect(verifyProduct(q, listing, listing, own).status).not.toBe("confirmed");
  expect(verifyProduct(q, listing, card, proof()).status).toBe("rejected");
});
test("техническая замена проверяет свой код, сертификат и разъёмы", () => {
  const technical: Query = { ...query, text: "Acme C20 кабель", selection: { kind: "product", models: ["Acme C20"] }, alternatives: { brand: "Acme", category: "кабель", exactText: "Acme C20 кабель", widerText: "кабель", kind: "coded", allowPack: false, allowBrand: true, replacementModel: "Other D20" } };
  const card = offer({ manufacturer: "Other", model: "D20", article: "D20", title: "Other D20 кабель" });
  const ownProof = proof({ manufacturer: "Other", model: "D20", article: "D20" });
  expect(verifyProduct(technical, card, card, ownProof)).toMatchObject({ status: "confirmed", alternative: { kind: "brand" } });
  expect(verifyProduct(technical, card, card, proof()).status).not.toBe("confirmed");
  for (const patch of [{ model: "D21", title: "Other D21 кабель" }, { variantDetails: { ...card.variantDetails!, connectors: null } }]) {
    const changed = { ...card, ...patch };
    expect(verifyProduct(technical, changed, changed, ownProof).status).not.toBe("confirmed");
  }
});
