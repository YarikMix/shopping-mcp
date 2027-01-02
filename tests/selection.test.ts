import { expect, test } from "bun:test";
import type { Offer, Query, Selection } from "../src/types.ts";
import { checkSelection, parseLengthMm, selectCandidates, validSelection, validAlternatives, classifyProduct, groupCandidates } from "../src/selection.ts";
import { verify } from "../src/verify.ts";
const offer = (sku: string, title: string, patch: Partial<Offer> = {}): Offer => ({ source: "ozon", url: `https://www.ozon.ru/product/synthetic-${sku}/`, title, sku, productId: sku, model: null, manufacturer: null, article: null, variant: null, sellerId: "seller", offerId: sku, city: "Москва", priceKopecks: 10000, conditionalPrice: null, feeKopecks: 0, inStock: true, orderable: true, checkedAt: "2027-01-02T00:00:00Z", evidence: [], ...patch });
const syrup: Query = { text: "сироп Barline Ваниль 375 мл", city: "Москва", sources: ["ozon"], selection: { kind: "product", models: ["Barline Ваниль"] }, requirements: [{ field: "Вкус", value: "Ваниль" }, { field: "Объем, мл", value: "375" }], alternatives: { kind: "descriptive", brand: "Barline", category: "сироп", exactText: "сироп Barline Ваниль 375 мл", widerText: "сироп Ваниль", pack: { field: "Объем, мл", value: 375, unit: "ml" }, allowPack: true, allowBrand: true } };
test("принимает согласованную политику до отрицательных примеров", () => {
  expect(validAlternatives(syrup)).toBe(true);
});
test("точный товар, затем фасовка, затем другой бренд с доказательствами", () => {
  const cards = [offer("1", "Rioba Сироп Ваниль 375 мл", { manufacturer: "Rioba" }), offer("2", "Barline Сироп Ваниль (Vanilla) 1л"), offer("3", "Сироп Barline Ваниль 0,375 л")];
  expect(groupCandidates(syrup, cards)).toMatchObject({ exact: [cards[2]], pack: [cards[1]], brand: [cards[0]] });
  expect(classifyProduct(syrup, cards[1])).toMatchObject({ kind: "pack", requested: "375 ml", actual: "1000 ml", quantity: { value: 1000, unit: "ml" } });
  expect(classifyProduct(syrup, cards[1]).evidence).toContainEqual({ field: "Вкус", value: "Ваниль", url: cards[1].url, checkedAt: cards[1].checkedAt });
});
test("явный другой вкус не занимает точную очередь, неполное название допускает уточнение", () => {
  const other = offer("1", "Barline Сироп Карамель 375 мл");
  const generic = offer("2", "Barline Сироп премиальный 375 мл");
  const exact = offer("3", "Barline Сироп Ваниль 375 мл");
  expect(classifyProduct(syrup, other).kind).toBe("excluded");
  expect(classifyProduct(syrup, offer("4", "Barline Сироп Ваниль Карамель 375 мл")).kind).toBe("excluded");
  expect(classifyProduct(syrup, offer("5", "Barline Сироп Ваниль (Vanilla) 375 мл")).kind).toBe("exact");
  const partial = offer("partial", "Barline Сироп Ваниль");
  expect(groupCandidates(syrup, [generic, other, partial, exact])).toMatchObject({ exact: [exact, partial], deferred: [generic] });
  expect(classifyProduct(syrup, { ...generic, evidence: [{ field: "Вкус", value: "Ваниль", url: generic.url, checkedAt: generic.checkedAt }] }).kind).toBe("exact");
});
test("признак очереди сохраняет неизвестный вердикт и границы варианта", () => {
  const evidence = (field: string, value: string) => ({ field, value, url: "https://www.ozon.ru/product/synthetic-1/", checkedAt: "2027-01-02" });
  const cards = [
    offer("title", "Barline Сироп Ваниль премиальный"),
    offer("alias", "Barline Сироп Vanilla"),
    offer("model", "Barline Сироп премиальный", { model: "Ваниль" }),
    offer("full-model", "Barline Сироп премиальный", { model: "Barline Ваниль" }),
    offer("field", "Barline Сироп премиальный", { evidence: [evidence("Вкус", "Ваниль")] }),
    offer("details", "Barline Сироп премиальный", { variantDetails: { lengthMm: null, speedGbps: null, usb4: null, connectors: null, evidence: [evidence("Вкус", "Ваниль")] } }),
  ];
  for (const card of cards) expect(classifyProduct(syrup, card).kind).toBe("unknown");
  expect(groupCandidates(syrup, cards)).toMatchObject({ exact: cards, deferred: [] });
  const compatible = offer("compatible", "Barline Сироп премиальный для Ваниль");
  const suffix = offer("suffix", "Barline Сироп Ванильный");
  expect(groupCandidates(syrup, [compatible, suffix])).toMatchObject({ exact: [], deferred: [compatible, suffix] });
  for (const title of ["Barline Сироп без Ваниль", "Barline Сироп Ваниль или Карамель", "Barline Сироп ассорти Ваниль", "Barline Сироп Ваниль / Карамель"])
    expect(groupCandidates(syrup, [offer("ambiguous", title)])).toMatchObject({ exact: [], deferred: [] });
});
test("целая многословная фраза нужна для ранней очереди", () => {
  const q: Query = { ...syrup, text: "сироп Barline Солёная карамель 375 мл", selection: { kind: "product", models: ["Barline Солёная карамель"] }, requirements: [{ field: "Объем, мл", value: "375" }], alternatives: { ...syrup.alternatives!, exactText: "сироп Barline Солёная карамель 375 мл", widerText: "сироп Солёная карамель" } };
  const full = offer("full", "Barline Сироп Солёная карамель");
  const word = offer("word", "Barline Сироп карамель");
  const compatible = offer("compatible", "Barline Сироп для Солёная карамель");
  expect(groupCandidates(q, [word, compatible, full])).toMatchObject({ exact: [full], deferred: [word, compatible] });
});
test("описание без неизменяемого варианта не получает отложенную очередь", () => {
  const q: Query = { ...syrup, text: "сироп Barline 375 мл", selection: { kind: "product", models: ["Barline"] }, requirements: [{ field: "Объем, мл", value: "375" }], alternatives: { ...syrup.alternatives!, exactText: "сироп Barline 375 мл", widerText: "сироп" } };
  const card = offer("partial", "Barline премиальный");
  expect(classifyProduct(q, card).kind).toBe("unknown");
  expect(groupCandidates(q, [card])).toMatchObject({ exact: [card], deferred: [] });
});
test("не требует дублировать доказанные поля идентичности в названии и evidence", () => {
  const card = offer("123", "Barline Сироп Ваниль 375 мл");
  const q: Query = { ...syrup, requirements: [...syrup.requirements, { field: "sku", value: "123" }, { field: "city", value: "Москва" }] };
  expect(classifyProduct(q, card).kind).toBe("exact");
  expect(classifyProduct(q, { ...card, sku: "124" }).kind).toBe("excluded");
  expect(classifyProduct(q, { ...card, sku: null }).kind).toBe("unknown");
});
test("не подменяет вкус, размерность, состав и категорию", () => {
  for (const title of ["Barline Сироп Карамель 375 мл", "Barline Сироп Ваниль-карамель 375 мл", "Barline Сироп без ванили 375 мл", "Barline Сироп Ваниль 2 × 375 мл", "Barline Сироп Ваниль 375 г", "Rioba Сироп Ваниль 1 л", "Barline Свеча Ваниль 375 мл", "Barline Сироп Ваниль 10%", "Barline Сироп набор Ваниль и Карамель 375 мл", "Barline Сироп Ваниль или Карамель 375 мл"])
    expect(["excluded", "unknown"]).toContain(classifyProduct(syrup, offer("1", title)).kind);
});
test("не принимает противоречивые поля, рекомендации и неоднозначные количества", () => {
  const evidence = (field: string, value: string) => [{ field, value, url: "https://www.ozon.ru/product/synthetic-1/", checkedAt: "2027-01-02" }];
  for (const card of [offer("1", "Barline Сироп Ваниль 375 мл", { manufacturer: "Rioba" }), offer("1", "Barline Сироп Ваниль 375 мл", { evidence: evidence("Вкус", "Карамель") }), offer("1", "Barline Сироп Ваниль 375 мл", { evidence: evidence("Объем, мл", "1000") }), offer("1", "Barline Сироп Ваниль 375 мл / 1 л"), offer("1", "Товар для сиропа Barline Ваниль 375 мл")])
    expect(["excluded", "unknown"]).toContain(classifyProduct(syrup, card).kind);
  expect(classifyProduct(syrup, offer("1", "Сироп Ваниль 375 мл")).kind).not.toBe("brand");
});
test("сохраняет жёсткую фасовку и марку, неполные точные идут после доказанных", () => {
  const hardPack: Query = { ...syrup, alternatives: { ...syrup.alternatives!, allowPack: false, widerText: "сироп Ваниль 375 мл" } };
  const hardBrand: Query = { ...syrup, alternatives: { ...syrup.alternatives!, allowBrand: false, widerText: "сироп Barline Ваниль" } };
  expect(validAlternatives(hardPack)).toBe(true);
  expect(validAlternatives(hardBrand)).toBe(true);
  expect(classifyProduct(hardPack, offer("1", "Barline Сироп Ваниль 1 л")).kind).not.toBe("pack");
  expect(classifyProduct(hardBrand, offer("1", "Rioba Сироп Ваниль 375 мл", { manufacturer: "Rioba" })).kind).not.toBe("brand");
  const partial = offer("partial", "Сироп Barline Ваниль");
  const exact = offer("exact", "Сироп Barline Ваниль 375 мл");
  expect(groupCandidates(syrup, [partial, exact, offer("other", "Книга")]).exact).toEqual([exact, partial]);
});
test("строго проверяет политику и исходную фасовку", () => {
  for (const patch of [{ widerText: "https://example.org/" }, { widerText: "site:example.org сироп" }, { widerText: "сироп | свеча" }, { brand: " " }, { brand: "x".repeat(201) }, { extra: true }, { allowBrand: false, allowPack: false }, { pack: { field: "Объем, мл", value: 0, unit: "ml" } }, { pack: { field: "Объем, мл", value: 375, unit: "g" } }, { pack: { field: "Длина", value: 375, unit: "ml" } }])
    expect(validAlternatives({ ...syrup, alternatives: { ...syrup.alternatives!, ...patch } } as Query)).toBe(false);
  expect(validAlternatives({ ...syrup, url: "https://www.ozon.ru/product/a-1/", text: undefined } as Query)).toBe(false);
  expect(validAlternatives({ ...syrup, selection: { kind: "product", models: ["Barline Ваниль", "Rioba Ваниль"] } })).toBe(false);
  expect(validAlternatives({ ...syrup, requirements: [{ field: "Объем, мл", value: "500" }] })).toBe(false);
});
test("не ослабляет неизменяемые признаки или публичность поисковых строк", () => {
  for (const widerText of ["сироп Карамель", "сироп Ваниль site：example.org", "сироп Ваниль example.org", "сироп Ваниль OR Карамель", "сироп Ваниль -Barline"])
    expect(validAlternatives({ ...syrup, alternatives: { ...syrup.alternatives!, widerText } })).toBe(false);
});
test("структурированное поле не скрывает составной вкус и несколько бутылок", () => {
  for (const title of ["Barline Сироп Ваниль-карамель 375 мл", "Barline Сироп Ваниль 375 мл, 2 шт", "Barline Сироп Ваниль 375 мл, 2 бутылки"])
    expect(["unknown", "excluded"]).toContain(classifyProduct(syrup, offer("1", title, { evidence: [{ field: "Вкус", value: "Ваниль", url: "https://www.ozon.ru/product/synthetic-1/", checkedAt: "2027-01-02" }] })).kind);
});
test("количество бутылок только в evidence не становится другой фасовкой", () => {
  const card = offer("1", "Barline Сироп Ваниль 1 л");
  const count = (value: string) => ({ field: "Количество в упаковке, шт", value, url: card.url, checkedAt: card.checkedAt });
  expect(classifyProduct(syrup, { ...card, evidence: [count("1")] }).kind).toBe("pack");
  for (const value of ["2", "2 шт", "1–2", "несколько"]) {
    const multi = { ...card, evidence: [count(value)] };
    expect(["unknown", "excluded"]).toContain(classifyProduct(syrup, multi).kind);
    expect(groupCandidates(syrup, [multi])).toMatchObject({ exact: [], pack: [], brand: [] });
  }
  expect(classifyProduct(syrup, { ...card, variantDetails: { lengthMm: null, speedGbps: null, usb4: null, connectors: null, evidence: [count("2")] } }).kind).toBe("excluded");
});
test("латинский вкус перед категорией не становится частью марки", () => {
  const q: Query = { ...syrup, text: "сироп Barline Vanilla 375 мл", selection: { kind: "product", models: ["Barline Vanilla"] }, requirements: [{ field: "Вкус", value: "Vanilla" }, { field: "Объем, мл", value: "375" }], alternatives: { ...syrup.alternatives!, exactText: "сироп Barline Vanilla 375 мл", widerText: "сироп Vanilla" } };
  expect(validAlternatives(q)).toBe(true);
  for (const manufacturer of ["Barline", null])
    expect(classifyProduct(q, offer("1", "Barline Vanilla Сироп 375 мл", { manufacturer })).kind).toBe("exact");
  expect(classifyProduct(q, offer("1", "Barline Vanilla Сироп 375 мл", { manufacturer: "Rioba" })).kind).toBe("excluded");
});
test("извлекает однозначные признаки из структурированных полей без полного названия", () => {
  const card = offer("1", "Сироп", { manufacturer: "Barline", evidence: [{ field: "Вкус", value: "Ваниль", url: "https://www.ozon.ru/product/synthetic-1/", checkedAt: "2027-01-02" }, { field: "Объем, мл", value: "375", url: "https://www.ozon.ru/product/synthetic-1/", checkedAt: "2027-01-02" }] });
  expect(classifyProduct(syrup, card).kind).toBe("exact");
});
const coded: Query = { text: "кабель Acme AX100", city: "Москва", selection: { kind: "product", models: ["Acme AX100"] }, requirements: [{ field: "Функция", value: "передача данных" }], variantRequirements: { lengthMm: { min: 200, max: 250 }, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"], certification: "usb_if" }, alternatives: { kind: "coded", brand: "Acme", category: "кабель", exactText: "кабель Acme AX100", widerText: "кабель Example BX200", allowPack: false, allowBrand: true, replacementModel: "Example BX200" } };
test("название исследованной технической замены допускает чтение карточки, но не подтверждение", () => {
  const listing = offer("replacement", "Кабель Example BX200");
  expect(classifyProduct(coded, listing).kind).toBe("unknown");
  expect(groupCandidates(coded, [listing]).brand).toEqual([listing]);
  for (const patch of [{ title: "Кабель Example BX201" }, { manufacturer: "Wrong" }, { model: "BX201" }, { variantDetails: { lengthMm: 500, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"] as ["usb_c_male", "usb_c_male"], evidence: [] } }]) {
    const conflict = { ...listing, ...patch };
    expect(groupCandidates(coded, [conflict]).brand).toEqual([]);
  }
  expect(groupCandidates(coded, [offer("unrelated", "Кабель Example")]).brand).toEqual([]);
  expect(validAlternatives({ ...coded, alternatives: { ...coded.alternatives!, widerText: "кабель Example BX-200" } })).toBe(true);
});
test("структурированный бренд описательного товара не равен изготовителю", () => {
  const card = offer("brand", "Barline Сироп Ваниль 1 л", { manufacturer: "ООО Фабрика" });
  const field = (name: string, value: string) => ({ field: name, value, url: card.url, checkedAt: card.checkedAt });
  expect(classifyProduct(syrup, { ...card, evidence: [field("Бренд", "Barline")] }).kind).toBe("pack");
  expect(classifyProduct(syrup, { ...card, title: "Barline Сироп Ваниль 375 мл", evidence: [field("brand", "Barline")] }).kind).toBe("exact");
  for (const evidence of [[field("Бренд", "Rioba")], [field("Бренд", "Barline"), field("brand", "Rioba")], [field("Бренд", "Barline"), field("manufacturer", "Другая фабрика")]])
    expect(classifyProduct(syrup, { ...card, evidence }).kind).toBe("excluded");
});
test("дополнительные слова неизвестного вкуса требуют структурированного подтверждения", () => {
  for (const flavor of ["Корица", "Кардамон", "Мускат"]) {
    const card = offer("flavor", `Barline Сироп Ваниль ${flavor} 1 л`);
    expect(["unknown", "excluded"]).toContain(classifyProduct(syrup, card).kind);
    expect(groupCandidates(syrup, [card]).pack).toEqual([]);
    expect(classifyProduct(syrup, { ...card, evidence: [{ field: "Вкус", value: `Ваниль ${flavor}`, url: card.url, checkedAt: card.checkedAt }] }).kind).toBe("excluded");
  }
  const card = offer("proven", "Barline Сироп Ваниль премиальный 1 л");
  expect(classifyProduct(syrup, { ...card, evidence: [{ field: "Вкус", value: "Ваниль", url: card.url, checkedAt: card.checkedAt }] }).kind).toBe("pack");
  expect(classifyProduct(syrup, offer("purpose", "Barline Сироп Ваниль (Vanilla) 1л для кофе и коктейлей")).kind).toBe("pack");
});
test("количество выбранного варианта согласуется с названием и характеристиками", () => {
  const card = offer("variant", "Barline Сироп Ваниль 375 мл");
  for (const patch of [{ variant: "1 л" }, { evidence: [{ field: "variant", value: "1 л", url: card.url, checkedAt: card.checkedAt }] }, { variantDetails: { lengthMm: null, speedGbps: null, usb4: null, connectors: null, evidence: [{ field: "Вариант", value: "1 л", url: card.url, checkedAt: card.checkedAt }] } }])
    expect(classifyProduct(syrup, { ...card, ...patch }).kind).toBe("excluded");
  expect(classifyProduct(syrup, { ...card, variant: "0,375 л" }).kind).toBe("exact");
});
test("код требует конкретную замену другой марки и проверенные технические свойства", () => {
  expect(validAlternatives(coded)).toBe(true);
  expect(validAlternatives({ ...coded, alternatives: { ...coded.alternatives!, replacementModel: "Acme AX101" } })).toBe(false);
  expect(validAlternatives({ ...coded, alternatives: { ...coded.alternatives!, allowPack: true, pack: { field: "Длина", value: 200, unit: "g" } } })).toBe(false);
  const card = offer("1", "Кабель Example BX200", { manufacturer: "Example", model: "BX200", variantDetails: { lengthMm: 200, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"], evidence: [] }, evidence: [{ field: "Функция", value: "передача данных", url: "https://www.ozon.ru/product/synthetic-1/", checkedAt: "2027-01-02" }] });
  expect(classifyProduct(coded, card).kind).toBe("brand");
  expect(classifyProduct(coded, { ...card, variantDetails: undefined }).kind).not.toBe("brand");
  expect(classifyProduct(coded, { ...card, variantDetails: { ...card.variantDetails!, speedGbps: 20 } }).kind).toBe("excluded");
  expect(classifyProduct(coded, { ...card, variantDetails: { ...card.variantDetails!, lengthMm: 500 } }).kind).toBe("excluded");
  expect(classifyProduct(coded, { ...card, title: "Кабель Example BX201" }).kind).not.toBe("brand");
  expect(classifyProduct({ ...coded, alternatives: { ...coded.alternatives!, replacementModel: undefined } }, card).kind).not.toBe("brand");
  expect(checkSelection({ kind: "product", models: ["Acme AX100"] }, offer("1", "Acme AX101 500 Вт"))).toBe("mismatch");
  expect(validAlternatives({ ...coded, alternatives: { ...coded.alternatives!, kind: "descriptive" } })).toBe(false);
});
test("расширенная строка не ослабляет обязательные технические свойства", () => {
  for (const suffix of ["20 см", "0,25 м", "USB4 40 Gbps", "USB-C male - USB-C male 20 см"])
    expect(validAlternatives({ ...coded, alternatives: { ...coded.alternatives!, widerText: `кабель Example BX200 ${suffix}` } })).toBe(true);
  for (const suffix of ["50 см", "1 метр", "20–50 см", "USB3.2", "20 Gbps", "USB-C male - USB-C female 20 см"])
    expect(validAlternatives({ ...coded, alternatives: { ...coded.alternatives!, widerText: `кабель Example BX200 ${suffix}` } })).toBe(false);
});
test("числовой артикул остаётся кодом, измерения не становятся моделью", () => {
  const numeric: Query = { ...coded, text: "кабель Acme 12345", selection: { kind: "product", models: ["Acme 12345"] }, alternatives: { ...coded.alternatives!, exactText: "кабель Acme 12345", replacementModel: "Example 67890", widerText: "кабель Example 67890" } };
  expect(validAlternatives(numeric)).toBe(true);
  expect(validAlternatives({ ...numeric, alternatives: { ...numeric.alternatives!, kind: "descriptive", replacementModel: undefined } })).toBe(false);
  const dimensions: Query = { text: "кабель Acme USB4 20 см", city: "Москва", selection: { kind: "product", models: ["Acme USB4 20 см"] }, requirements: [], alternatives: { kind: "descriptive", brand: "Acme", category: "кабель", exactText: "кабель Acme USB4 20 см", widerText: "кабель USB4 20 см", allowBrand: true, allowPack: false } };
  expect(validAlternatives(dimensions)).toBe(true);
  expect(validAlternatives({ ...coded, text: "кабель Acme AX101", alternatives: { ...coded.alternatives!, exactText: "кабель Acme AX101" } })).toBe(false);
});
test("масса нормализуется отдельно от объёма, технические единицы не становятся кодами", () => {
  const mass: Query = { ...syrup, text: "сироп Barline Ваниль 375 г", requirements: [{ field: "Вкус", value: "Ваниль" }, { field: "Масса, г", value: "375" }], alternatives: { ...syrup.alternatives!, exactText: "сироп Barline Ваниль 375 г", pack: { field: "Масса, г", value: 375, unit: "g" } } };
  expect(validAlternatives(mass)).toBe(true);
  expect(classifyProduct(mass, offer("1", "Barline Сироп Ваниль 1 кг"))).toMatchObject({ kind: "pack", quantity: { value: 1000, unit: "g" } });
  expect(classifyProduct(syrup, offer("1", "Barline Сироп Ваниль 375 мл, 10%" )).kind).toBe("exact");
});
const query = (selection: Selection): Query => ({ text: "товар", city: "Москва", requirements: [], selection });
const rank = (q: Query, offers: Offer[]) => selectCandidates(q, offers).candidates.map(item => item.sku);
test("не отдаёт пять мест продавцам первого финалиста", () => {
  const q = query({ kind: "product", models: ["Acme AX100", "Example BX200"] });
  const offers = [1, 2, 3, 4, 5].map(n => offer(String(n), "Acme AX100"));
  offers.push(offer("6", "Example BX200"));
  expect(rank(q, offers).slice(0, 5)).toEqual(["1", "6", "2", "3", "4"]);
  expect(offers.map(item => item.sku)).toEqual(["1", "2", "3", "4", "5", "6"]);
});
test("отделяет совместимую деталь от собственного изделия", () => {
  const parts = [offer("7", "Основание чаши для Moulinex LM811D10"), offer("8", "Муфта для Moulinex LM811D10")];
  expect(rank(query({ kind: "product", models: ["Moulinex LM811D10"] }), parts)).toEqual([]);
  expect(rank(query({ kind: "accessory", models: [] }), parts)).toEqual(["7", "8"]);
  expect(checkSelection({ kind: "product", models: ["Ninja BN750EU"] }, offer("9", "Блендер Ninja BN750EU с ножом"))).toBe("match");
});
test("сохраняет границы, суффиксы, производителя и конфликт собственных полей", () => {
  const selection: Selection = { kind: "product", models: ["Acme AX100"] };
  for (const title of ["Acme AX100X", "Acme AX100.2", "Acme AX100/2", "Acme AX100-2", "Acme AX1000"]) expect(checkSelection(selection, offer("1", title))).not.toBe("match");
  expect(checkSelection(selection, offer("1", "ACME AX-100"))).toBe("match");
  expect(checkSelection(selection, offer("1", "Acme AX101", { model: "AX100", manufacturer: "Acme" }))).not.toBe("match");
  expect(checkSelection(selection, offer("1", "Acme AX100", { manufacturer: "Example", model: "AX100" }))).not.toBe("match");
  expect(checkSelection(selection, offer("1", "Товар"))).toBe("unknown");
  expect(checkSelection(selection, offer("1", "Товар Acme"))).toBe("unknown");
  expect(checkSelection(selection, offer("1", "Acme AX100 или AX101"))).not.toBe("match");
  expect(checkSelection(selection, offer("1", "Acme AX100 / AX101"))).not.toBe("match");
  expect(checkSelection(selection, offer("1", "Товар", { manufacturer: "Acme", model: "AX100" }))).toBe("match");
  expect(checkSelection(selection, offer("1", "Acme AX100", { manufacturer: "AX100", model: "AX100" }))).not.toBe("match");
  expect(checkSelection({ kind: "product", models: ["Example Labs AX100"] }, offer("1", "Товар", { manufacturer: "Example Labs", model: "AX100" }))).toBe("match");
});
test("не исключает неполную модель из-за числовой характеристики", () => {
  const selection: Selection = { kind: "product", models: ["Acme AX100"] };
  const incomplete = offer("power", "Блендер Acme 1000 Вт");
  expect(checkSelection(selection, incomplete)).toBe("unknown");
  expect(rank(query(selection), [incomplete])).toEqual(["power"]);
  expect(checkSelection(selection, offer("neighbor", "Блендер Acme AX101 1000 Вт"))).toBe("mismatch");
});
test("индекс той же семьи не становится весом и не занимает места точной модели", () => {
  const q = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  const neighbors = [
    offer("1037", "Блендер Polaris PTB 1037G, настольный, стекло, 1,75л, 1200Вт, графитовый"),
    offer("1834", "Блендер Polaris PTB 1834G"),
    offer("0511", "Блендер Polaris PTB 0511G"),
  ];
  expect(rank(q, neighbors)).toEqual([]);
  for (const card of neighbors) expect(verify(q, card, card, null).status).toBe("rejected");
  const conflicting = { ...neighbors[0], manufacturer: "Polaris", model: "PTB 2610GL" };
  expect(verify(q, conflicting, conflicting, null).status).toBe("rejected");
  const alternatives = query({ kind: "product", models: ["Polaris PTB 2610GL", "Polaris PTB 1037G"] });
  expect(rank(alternatives, neighbors)).toEqual(["1037"]);
  expect(rank(query({ kind: "product", models: ["Acme MX500GL"] }), [offer("synthetic", "Блендер Acme MX 250G")])).toEqual([]);
});
const otherFamilies = [
  offer("grill", "Гриль Polaris PGP 3018, 2200Вт"),
  offer("air", "Аэрогриль электрический 4 л, Polaris PAF 4001 Wi-Fi"),
  offer("duo", "Аэрогриль электрический Polaris PAF 1402W DUO"),
];
test("явная другая семья с числовым индексом того же бренда не занимает места модели", () => {
  const q = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  expect(rank(q, otherFamilies)).toEqual([]);
  expect(selectCandidates(q, otherFamilies).reasons.join(" ")).toMatch(/модел/iu);
  expect(rank(query({ kind: "product", models: ["Acme AX100"] }), [offer("other", "Товар Acme QP 3001")])).toEqual([]);
  const allowed = query({ kind: "product", models: ["Polaris PTB 2610GL", "Polaris PGP 3018"] });
  expect(rank(allowed, otherFamilies)).toEqual(["grill"]);
});
test("verify отвергает чужую собственную семью даже при полях запрошенной модели", () => {
  const q = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  for (const card of otherFamilies) {
    expect(verify(q, card, card, null).status).toBe("rejected");
    const conflicting = { ...card, manufacturer: "Polaris", model: "PTB 2610GL" };
    expect(verify(q, conflicting, conflicting, null).status).toBe("rejected");
  }
});
test("поиск не считает мощность, объём, SKU и неполную модель чужим семейством", () => {
  const q = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  const incomplete = [offer("power", "Блендер Polaris 2200Вт"), offer("numeric-power", "Блендер Polaris PTB 1200 Вт"), offer("number", "Блендер Polaris, 4 л"), offer("brand", "Блендер Polaris"), offer("family", "Блендер Polaris PTB"), offer("sku", "Блендер Polaris PTB, код товара 3018", { sku: "3018" })];
  const exact = offer("exact", "Блендер Polaris PTB 2610GL, 1200Вт");
  expect(rank(q, [...incomplete, exact])).toEqual(["exact", "power", "numeric-power", "number", "brand", "family", "3018"]);
  expect(verify(q, exact, exact, null).status).toBe("confirmed");
  for (const card of incomplete) expect(verify(q, card, card, null).status).toBe("insufficient_data");
  const earlier = offer("earlier", "Блендер Polaris PTB 1530G");
  const earlierQuery = query({ kind: "product", models: ["Polaris PTB 1530G"] });
  expect(rank(earlierQuery, [earlier])).toEqual(["earlier"]);
  expect(verify(earlierQuery, earlier, earlier, null).status).toBe("confirmed");
  const vitamix = query({ kind: "product", models: ["Vitamix Explorian E310"] });
  expect(rank(vitamix, [offer("complete", "Блендер Vitamix Explorian E310"), offer("partial", "Блендер Vitamix 1200Вт")])).toEqual(["complete", "partial"]);
});
test("разнесённые собственные серии не расходуют карточки точной модели", () => {
  const exact = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  const titles = [
    "POLARIS Отпариватель вертикальный напольный для одежды PGS 2300VA, 10 режимов отпаривания, съёмный бак 2 литра",
    "POLARIS Прибор для выпечки многофункциональный гриль PST 1305 со съемными панелями, вафельница, мультипекарь, серебристый",
    "POLARIS Мясорубка электрическая мощная PMG 1852 RUS",
  ];
  for (const fields of [{ manufacturer: "Polaris", model: null }, { manufacturer: null, model: null }]) {
    const foreign = titles.map((title, index) => offer(`foreign-${index}`, title, fields));
    expect(rank(exact, foreign)).toEqual([]);
    for (const card of foreign) expect(verify(exact, card, card, null).status).toBe("rejected");
  }
  const conflict = offer("conflict", titles[0], { manufacturer: "Polaris", model: "PTB 2610GL" });
  expect(verify(exact, conflict, conflict, null).status).toBe("rejected");
  const synthetic = query({ kind: "product", models: ["Acme AX100"] });
  expect(rank(synthetic, [offer("separated", "Acme Прибор для кухни QP 3001"), offer("after", "Прибор многофункциональный Acme настольный QP 3001")])).toEqual([]);
});
test("целевой разнесённый код и неполные описания не становятся чужой серией", () => {
  const exact = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  const incomplete = [
    offer("separated", "POLARIS Блендер стационарный PTB 2610GL"),
    offer("purpose", "POLARIS Блендер для смузи PTB 2610GL"),
    offer("power", "POLARIS Блендер стационарный для коктейлей 1200 Вт, вес 1037g"),
    offer("family", "POLARIS Блендер для смузи PTB, вес 2kg"),
    offer("brand", "Блендер стационарный для смузи", { manufacturer: "Polaris" }),
  ];
  const complete = offer("complete", "Блендер Polaris PTB 2610GL, для смузи, 1200 Вт, вес 1037g");
  expect(rank(exact, [...incomplete, complete])).toEqual(["complete", "separated", "purpose", "power", "family", "brand"]);
  expect(verify(exact, complete, complete, null).status).toBe("confirmed");
  for (const card of incomplete) expect(verify(exact, card, card, null).status).toBe("insufficient_data");
  const alternative = query({ kind: "product", models: ["Polaris PGS 2300VA"] });
  const steamer = offer("steamer", "POLARIS Отпариватель вертикальный напольный для одежды PGS 2300VA", { manufacturer: "Polaris" });
  expect(rank(alternative, [steamer])).toEqual(["steamer"]);
  expect(verify(alternative, steamer, steamer, null).status).toBe("insufficient_data");
});
test("разнесённая серия не берётся из перечня совместимости", () => {
  const exact = query({ kind: "product", models: ["Acme AX100"] });
  const compatible = [
    offer("own", "Acme AX100 для Example QP 3001"),
    offer("explicit", "Acme AX100, совместим с Example QP 3001"),
    offer("english", "Acme AX100 compatible with Example QP 3001"),
  ];
  expect(rank(exact, compatible)).toEqual(["own", "explicit", "english"]);
  for (const card of compatible) expect(verify(exact, card, card, null).status).toBe("confirmed");
  const incomplete = offer("compatibility", "Товар Acme для Acme AX100, QP 3001");
  expect(rank(exact, [incomplete])).toEqual(["compatibility"]);
  expect(verify(exact, incomplete, incomplete, null).status).toBe("insufficient_data");
  const onlyCompatible = offer("only-compatible", "Товар для Acme AX100, QP 3001");
  expect(rank(exact, [onlyCompatible])).toEqual([]);
  expect(verify(exact, onlyCompatible, onlyCompatible, null).status).not.toBe("confirmed");
});
test("собственная модель детали не конфликтует с назначением через тип прибора", () => {
  const accessory = query({ kind: "accessory", models: ["Acme AX100"] });
  const compatible = offer("attachment", "Насадка Acme AX100 для блендера Example QP 3001");
  expect(rank(accessory, [compatible])).toEqual(["attachment"]);
  expect(verify(accessory, compatible, compatible, null).status).toBe("confirmed");
  const incomplete = offer("incomplete", "Насадка Acme для настольного прибора Example QP 3001");
  expect(rank(accessory, [incomplete])).toEqual(["incomplete"]);
  expect(verify(accessory, incomplete, incomplete, null).status).toBe("insufficient_data");
  const onlyCompatible = offer("only-compatible", "Насадка для блендера Acme AX100");
  expect(rank(accessory, [onlyCompatible])).toEqual([]);
  expect(verify(accessory, onlyCompatible, onlyCompatible, null).status).not.toBe("confirmed");
  const foreign = offer("foreign", "Насадка Acme AX101 для блендера Acme AX100");
  expect(rank(accessory, [foreign])).toEqual([]);
  expect(verify(accessory, foreign, foreign, null).status).toBe("rejected");
  const whole = offer("whole", "Прибор Acme AX100 для обслуживания устройства Example QP 3001");
  const product = query({ kind: "product", models: ["Acme AX100"] });
  expect(rank(product, [whole])).toEqual(["whole"]);
  expect(verify(product, whole, whole, null).status).toBe("confirmed");
});
test("полные единицы мощности и веса не отвергают точную собственную модель", () => {
  const exact = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  const matching = [
    offer("plural", "Polaris PTB 2610GL, power 1200 watts, weight 2 kilograms"),
    offer("singular", "Polaris PTB 2610GL, power 1 watt, weight 1 kilogram"),
    offer("grams", "Polaris PTB 2610GL, power 1200 watts, weight 2000 grams"),
    offer("russian", "Polaris PTB 2610GL, мощность 1200 ватт, масса 2 килограмма"),
    offer("joined", "Polaris PTB 2610GL, power 1200watts, weight 2kilograms"),
    offer("decimal", "Polaris PTB 2610GL, power 1200 watts, weight 2,5 kilograms"),
  ];
  expect(rank(exact, matching)).toEqual(["plural", "singular", "grams", "russian", "joined", "decimal"]);
  for (const card of matching) expect(verify(exact, card, card, null).status).toBe("confirmed");
});
test("полные единицы не вытесняют неполное релевантное предложение", () => {
  const exact = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  const incomplete = [
    offer("brand", "Polaris, power 1200 watts, weight 2 kilograms"),
    offer("family", "Polaris PTB, power 1200 watts, weight 2000 grams"),
    offer("fields", "Блендер, power 1200 watts, weight 1 kilogram", { manufacturer: "Polaris" }),
    offer("decimal", "Polaris, power 1200watts, weight 2,5kilograms"),
  ];
  expect(rank(exact, incomplete)).toEqual(["brand", "family", "fields", "decimal"]);
  for (const card of incomplete) expect(verify(exact, card, card, null).status).toBe("insufficient_data");
});
test("verify отвергает соседний индекс даже при заявленных полях искомой модели", () => {
  const q = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  for (const fields of [{}, { manufacturer: "Polaris", model: "PTB 2610GL" }]) {
    const card = offer("neighbor", "Блендер Polaris PTB 1037G, настольный, стекло, 1,75л, 1200Вт, графитовый", fields);
    expect(verify(q, card, card, null).status).toBe("rejected");
  }
});
test("семья модели не превращает фактический вес, мощность и неполный бренд в конфликт", () => {
  const q = query({ kind: "product", models: ["Polaris PTB 2610GL"] });
  const matching = offer("exact", "Блендер Polaris PTB 2610GL, вес 1037g, 1200Вт, 1,75л");
  const incomplete = [offer("brand", "Блендер Polaris, вес 1037g, 1200Вт"), offer("family", "Блендер Polaris PTB, вес 1037g, мощность 1200Вт"), offer("family-power", "Блендер Polaris PTB 1200Вт"), offer("family-weight", "Блендер Polaris PTB 2kg")];
  expect(rank(q, [...incomplete, matching])).toEqual(["exact", "brand", "family", "family-power", "family-weight"]);
  expect(verify(q, matching, matching, null).status).toBe("confirmed");
  for (const card of incomplete) expect(verify(q, card, card, null).status).toBe("insufficient_data");
  const measuredModel = offer("grams", "Товар Acme MX 200G, вес 1037g");
  expect(rank(query({ kind: "product", models: ["Acme MX 200G"] }), [measuredModel])).toEqual(["grams"]);
});
test("не смешивает границы обозначения с соседними словами", () => {
  const selection: Selection = { kind: "product", models: ["Acme AX100"] };
  for (const title of ["Acme AX100 серый", "Acme AX100 для дома"]) expect(checkSelection(selection, offer("1", title))).toBe("match");
  expect(checkSelection({ kind: "product", models: ["Polaris PTB 2610GL"] }, offer("2", "Polaris PTB 2610GL 2800 Вт"))).toBe("match");
  expect(checkSelection({ kind: "product", models: ["Example Labs AX100"] }, offer("3", "Example Labs AX100", { model: "AX100" }))).toBe("match");
});
test("считает запятую границей названия, не отбрасывая значимый суффикс кода", () => {
  const selection: Selection = { kind: "product", models: ["Acme AX100"] };
  const exact = offer("comma", "Acme AX100, серый");
  expect(checkSelection(selection, exact)).toBe("match");
  expect(rank(query(selection), [offer("unclear", "Товар"), exact])).toEqual(["comma"]);
  expect(checkSelection({ kind: "product", models: ["Polaris PTB 2610GL"] }, offer("observed", "Блендер Polaris PTB 2610GL, 2800Вт, сенсорное управление"))).toBe("match");
  for (const title of ["Acme AX100,2", "Acme AX100X, серый", "Acme AX100.2, серый", "Acme AX100/2, серый", "Acme AX100-2, серый"]) expect(checkSelection(selection, offer("suffix", title))).not.toBe("match");
});
test("не тратит места точного поиска на заголовки без признаков модели", () => {
  const selection: Selection = { kind: "product", models: ["Vitamix Explorian E310"] };
  const exact = query(selection);
  const unrelated = ["Swanson Kids Multivitamin Gummies", "Книга о жизни [Цифровая книга]", "Кружка 1 шт", "Для замены крышки Vitamix,Для блендера"].map((title, index) => offer(String(index), title));
  expect(rank(exact, unrelated)).toEqual([]);
  expect(selectCandidates(exact, unrelated).reasons.length).toBeGreaterThan(0);
  expect(checkSelection(selection, unrelated[0])).toBe("unknown");
  const incomplete = [offer("brand", "Блендер Vitamix"), offer("code", "Блендер E310"), offer("fields", "Блендер", { manufacturer: "Vitamix" })];
  expect(rank(exact, [...unrelated, ...incomplete])).toEqual(["brand", "code", "fields"]);
  expect(rank(query({ kind: "product", models: [] }), unrelated.slice(0, 3))).toEqual(["0", "1", "2"]);
  expect(rank(query({ kind: "accessory", models: [] }), [unrelated[3]])).toEqual(["3"]);
});
test("свидетельства неполного названия сохраняют границы и не берутся из совместимости", () => {
  const q = query({ kind: "product", models: ["Acme AX100", "Example BX200"] });
  const result = selectCandidates(q, [offer("prefix", "AcmeLab"), offer("suffix", "Товар AX1000"), offer("compat", "Товар для Acme AX100"), offer("brand", "Товар Example"), offer("code", "Товар AX-100")]);
  expect(result.candidates.map(item => item.sku)).toEqual(["brand", "code"]);
  expect(result.reasons.join(" ")).not.toMatch(/Acme|Example|AX100/);
});
test("исключает очевидные детали без маркера совместимости", () => {
  const coupling = offer("coupling", "Муфта Acme AX100");
  const base = offer("base", "Основание чаши");
  expect(checkSelection({ kind: "product", models: ["Acme AX100"] }, coupling)).toBe("mismatch");
  expect(rank(query({ kind: "product", models: ["Acme AX100"] }), [coupling])).toEqual([]);
  expect(checkSelection({ kind: "product", models: [] }, base)).toBe("mismatch");
  expect(rank(query({ kind: "product", models: [] }), [base])).toEqual([]);
  expect(rank(query({ kind: "accessory", models: [] }), [coupling, base])).toEqual(["coupling", "base"]);
});
test("объясняет исключение запчастей без запрета самостоятельных ножей и чаш", () => {
  const selection: Selection = { kind: "product", models: [] };
  const items = [offer("knife", "Нож кухонный Acme KN100"), offer("bread", "Нож для хлеба"), offer("bowl", "Чаша Acme BW100"), offer("part", "Нож для блендера Acme AX100"), offer("replacement", "Сменная чаша для блендера")];
  const result = selectCandidates(query(selection), items);
  expect(result.candidates.map(item => item.sku)).toEqual(["knife", "bread", "bowl"]);
  expect(result.reasons.join(" ")).toMatch(/запчаст|аксессуар/iu);
  expect(result.reasons.join(" ")).not.toContain("AX100");
});
test("кольцо основания и уплотнитель блендера не подменяют целый прибор по бренду", () => {
  const q = query({ kind: "product", models: ["Moulinex LM811D10"] });
  const parts = [offer("ring", "Кольцо основания блендера Moulinex Perfectmix+"), offer("seal", "Уплотнитель блендера Moulinex Perfectmix+")];
  expect(rank(q, parts)).toEqual([]);
  for (const card of parts) expect(verify(q, card, card, null).status).toBe("rejected");
  expect(rank(query({ kind: "accessory", models: [] }), parts)).toEqual(["ring", "seal"]);
  const whole = offer("whole", "Блендер Moulinex LM811D10 с кольцом основания и уплотнителем");
  expect(rank(q, [whole])).toEqual(["whole"]);
  expect(verify(q, whole, whole, null).status).toBe("confirmed");
});
test("отношение детали к прибору не запрещает самостоятельные кольца и уплотнители", () => {
  const q = query({ kind: "product", models: [] });
  const standalone = [offer("ring", "Кольцо Acme RG100"), offer("seal", "Уплотнитель дверной Example DS100"), offer("knife", "Нож кухонный Acme KN100")];
  const parts = [offer("base", "Кольцо основания комбайна Acme"), offer("bowl", "Уплотнитель чаши Example")];
  expect(rank(q, [...parts, ...standalone])).toEqual(["ring", "seal", "knife"]);
  expect(rank(query({ kind: "accessory", models: [] }), parts)).toEqual(["base", "bowl"]);
});
test("обычные обязательные свойства отсеивают известный конфликт, сохраняя неизвестное", () => {
  const q: Query = { ...query({ kind: "product", models: ["Acme AX100"] }), requirements: [{ field: "variant", value: "чёрный" }, { field: "length", value: "20 cm" }] };
  const items = [offer("wrong", "Acme AX100", { variant: "белый" }), offer("unknown", "Acme AX100"), offer("exact", "Acme AX100", { variant: " ЧЁРНЫЙ ", evidence: [{ field: "length", value: "0,2 м", url: offer("exact", "").url, checkedAt: "2027-01-02" }] }), offer("long", "Acme AX100", { evidence: [{ field: "length", value: "25 cm", url: offer("long", "").url, checkedAt: "2027-01-02" }] })];
  expect(rank(q, items)).toEqual(["exact", "unknown"]);
  expect(verify(q, items[2], items[2], null).status).toBe("confirmed");
  expect(verify(q, items[1], items[1], null).status).toBe("insufficient_data");
});
const cable: Query = { ...query({ kind: "product", models: [] }), variantRequirements: { lengthMm: { min: 200, max: 250 }, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"] } };
test("не подменяет короткий кабель длинным, диапазоном или гнездом", () => {
  const cables = [offer("1", "USB4 0,5 м"), offer("2", "USB4 2 м"), offer("3", "USB4 20 см или 1 м"), offer("4", "USB4 0.25 м"), offer("5", "USB4 200 мм"), offer("6", "USB4 200 мм", { variantDetails: { lengthMm: 200, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_female"], evidence: [] } })];
  expect(rank(cable, cables)).toEqual(["4", "5", "3"]);
  expect(rank(cable, [offer("7", "USB4 20–100 см"), offer("8", "USB4 0,5–2 м")])).toEqual(["7"]);
  expect(cables[3].variantDetails).toBeUndefined();
  expect(selectCandidates(cable, cables).reasons.join(" ")).not.toContain("USB4");
});
test("полные русские единицы отсеивают однозначно длинный вариант только при требовании длины", () => {
  const long = [offer("comma", "Кaбель USB4 1,5 метра"), offer("dot", "Кабель USB4 0.5 метра"), offer("one", "Кабель USB4 1 метр"), offer("cm", "Кабель USB4 50 сантиметров"), offer("mm", "Кабель USB4 300 миллиметров"), offer("range", "Кабель USB4 0,5–2 метра")];
  expect(rank(cable, long)).toEqual([]);
  const suitable = [offer("cm", "Кабель USB4 20 сантиметров"), offer("metre", "Кабель USB4 0,25 метра"), offer("mm", "Кабель USB4 250 миллиметров")];
  expect(rank(cable, suitable)).toEqual(["cm", "metre", "mm"]);
  const unclear = [offer("missing", "Кабель USB4"), offer("several", "Кабель USB4 20 сантиметров или 1 метр"), offer("all-long", "Кабель USB4 1 метр или 2 метра")];
  expect(rank(cable, unclear)).toEqual(["missing", "several", "all-long"]);
  expect(rank({ ...cable, variantRequirements: undefined }, long)).toEqual(["comma", "dot", "one", "cm", "mm", "range"]);
  expect(rank({ ...cable, variantRequirements: { connectors: ["usb_c_male", "usb_c_male"] } }, long)).toEqual(["comma", "dot", "one", "cm", "mm", "range"]);
});
test("явная несовместимая пара разъёмов не расходует карточки короткого кабеля", () => {
  const wrong = [offer("live", "Кабель Type-A 3.2 - Type-C USBC 3.1 Gen2 10Gb 3A 60w 0.2м"), offer("a-c", "Кабель USB-A — USB-C 20 cm"), offer("female", "Кабель USB-C male -> USB-C female 20 cm")];
  expect(rank(cable, wrong)).toEqual([]);
  expect(selectCandidates(cable, wrong).reasons.join(" ")).toMatch(/вариант/iu);
  expect(rank({ ...cable, variantRequirements: { lengthMm: { min: 200, max: 250 } } }, wrong)).toEqual(["live", "a-c", "female"]);
  const unknown = [offer("extension", "Удлинитель USB-C 20 cm"), offer("triple", "Кабель USB-A / USB-C / USB-A 20 cm"), offer("choice", "Кабель USB-A - USB-C или Lightning 20 cm"), offer("no-gender", "Кабель USB-C - USB-C USBC 20 cm")];
  expect(rank(cable, unknown)).toEqual(["extension", "triple", "choice", "no-gender"]);
  const cFemale: Query = { ...cable, variantRequirements: { connectors: ["usb_c_male", "usb_c_female"] } };
  expect(rank(cFemale, [wrong[2]])).toEqual(["female"]);
});
test("парные M и F через дефис без пробелов не подменяют два штекера", () => {
  const extension = [offer("extension", "Кабель-удлинитель Vcom USB-C(M)-USB-C(F) 80GBps, 240W, 8k@60Hz, 0.2м.")];
  expect(rank(cable, extension)).toEqual([]);
  const femaleAtEnd: Query = { ...cable, variantRequirements: { connectors: ["usb_c_male", "usb_c_female"] } };
  expect(rank(femaleAtEnd, extension)).toEqual(["extension"]);
  expect(rank({ ...cable, variantRequirements: { lengthMm: { min: 200, max: 250 } } }, extension)).toEqual(["extension"]);
  const reversed = offer("reverse", "Кабель Example USB-C(F)-USB-C(M) 20 см");
  const femaleAtStart: Query = { ...cable, variantRequirements: { connectors: ["usb_c_female", "usb_c_male"] } };
  expect(rank(femaleAtEnd, [reversed])).toEqual([]);
  expect(rank(femaleAtStart, [reversed])).toEqual(["reverse"]);
});
test("два явных M сохраняются независимо от слова удлинитель и регистра", () => {
  const matching = [
    offer("extension", "Кабель-удлинитель Vcom USB-C(M)-USB-C(M) 80GBps, 240W, 8k@60Hz, 0.2м."),
    offer("spaces", "Кабель Example USB-C ( m ) - USB-C ( m ) 200 мм"),
    offer("type", "Кабель Example Type-C(M)-Type-C(M) 20 см"),
  ];
  expect(rank(cable, matching)).toEqual(["extension", "spaces", "type"]);
  const femaleAtEnd: Query = { ...cable, variantRequirements: { connectors: ["usb_c_male", "usb_c_female"] } };
  expect(rank(femaleAtEnd, matching)).toEqual([]);
});
test("неоднозначные M и F не превращаются в известную пару", () => {
  const ambiguous = [
    offer("choice", "Кабель USB-C(M)-USB-C(M) или USB-C(F) 20 см"),
    offer("both", "Кабель USB-C(M)(F)-USB-C(M) 20 см"),
    offer("contradiction", "Кабель USB-C(M) female - USB-C(M) 20 см"),
    offer("triple", "Кабель USB-C(M)-USB-C(F)-USB-C(M) 20 см"),
    offer("unknown", "Кабель USB-C-USB-C 20 см"),
    offer("unit", "Кабель USB-C - USB-C, длина 0.2 (m)"),
  ];
  expect(rank(cable, ambiguous)).toEqual(["choice", "both", "contradiction", "triple", "unknown", "unit"]);
  const femaleAtEnd: Query = { ...cable, variantRequirements: { connectors: ["usb_c_male", "usb_c_female"] } };
  expect(rank(femaleAtEnd, ambiguous)).toEqual(["choice", "both", "contradiction", "triple", "unknown", "unit"]);
});
test("обозначения M в названии не становятся доказательством карточки", () => {
  const card = offer("hint", "Кабель USB4 USB-C(M)-USB-C(M) 40Gbps 20 см");
  const certified: Query = { ...cable, variantRequirements: { ...cable.variantRequirements, certification: "usb_if" } };
  expect(rank(certified, [card])).toEqual(["hint"]);
  const result = verify(certified, card, card, null);
  expect(result.status).toBe("insufficient_data");
  expect(result.offer.variantDetails?.connectors).toBeNull();
  expect(result.proof).toBeNull();
  expect(card.variantDetails).toBeUndefined();
});
test("подсказки длины и разъёмов в заголовке не становятся доказательством карточки или сертификата", () => {
  const card = offer("hint", "Кабель USB4 USB-C male - USB-C male 20 сантиметров, USB-IF certified 40 Gbps");
  expect(rank({ ...cable, variantRequirements: { ...cable.variantRequirements, certification: "usb_if" } }, [card])).toEqual(["hint"]);
  const checked = verify({ ...cable, variantRequirements: { ...cable.variantRequirements, certification: "usb_if" } }, card, card, null);
  expect(checked.status).toBe("insufficient_data");
  expect(checked.offer.variantDetails?.lengthMm).toBeNull();
  expect(checked.offer.variantDetails?.connectors).toBeNull();
  expect(checked.proof).toBeNull();
});
const olderUsb = [
  offer("live", "Кабель TUBON Удлинитель Type-C USBC USB3.2 Gen2x2 20Gb 240w 4K/60Hz UU07 0.2м"),
  offer("standard", "Кабель USB 3.2 Gen2x2 Type-C 20 см"),
  offer("speed", "Кабель USB-C 20Gbps 20 см"),
  offer("russian", "Кабель USB-C 10 Гбит/с 200 мм"),
  offer("megabits", "Кабель USB-C 20000 Мбит/с 20 см"),
];
test("однозначно старый стандарт и недостаточная скорость не расходуют проверку USB4", () => {
  expect(rank(cable, olderUsb)).toEqual([]);
  expect(rank({ ...cable, variantRequirements: { usb4: true } }, olderUsb)).toEqual(["speed", "russian", "megabits"]);
  expect(rank({ ...cable, variantRequirements: { speedGbps: 40 } }, olderUsb)).toEqual(["live", "standard"]);
  expect(rank({ ...cable, variantRequirements: { speedGbps: 10 } }, olderUsb)).toEqual(["live", "standard", "speed", "russian", "megabits"]);
  expect(selectCandidates(cable, olderUsb).reasons.join(" ")).toMatch(/вариант/iu);
});
test("не накладывает незапрошенные требования скорости и стандарта", () => {
  expect(rank({ ...cable, variantRequirements: undefined }, olderUsb)).toEqual(["live", "standard", "speed", "russian", "megabits"]);
  expect(rank({ ...cable, variantRequirements: { lengthMm: { min: 200, max: 250 } } }, olderUsb)).toEqual(["live", "standard", "speed", "russian", "megabits"]);
  const usb3 = { ...cable, variantRequirements: { usb4: false } };
  expect(rank(usb3, [offer("new", "Кабель USB4 20 cm"), olderUsb[1]])).toEqual(["standard"]);
});
test("не принимает объём памяти и неоднозначные GB или Gb за скорость кабеля", () => {
  const unknown = [
    offer("memory-before", "Кабель USB-C, память 20GB, 20 см"),
    offer("memory-after", "Кабель USB-C 20GB памяти, 20 см"),
    offer("storage", "Кабель USB-C, storage 20GB, 20 см"),
    offer("bare-bytes", "Кабель USB-C 20GB 20 см"),
    offer("bare-bits", "Кабель USB-C 20Gb 20 см"),
  ];
  expect(rank({ ...cable, variantRequirements: { speedGbps: 40 } }, unknown)).toEqual(["memory-before", "memory-after", "storage", "bare-bytes", "bare-bits"]);
});
test("не угадывает стандарт или скорость по совместимости, перечню или постороннему числу", () => {
  const unknown = [
    offer("empty", "Удлинитель USB-C 240w 4K/60Hz 20 cm"),
    offer("code", "Кабель Acme A20Gb 20 cm"),
    offer("multiple", "Кабель USB4 / USB3.2 20/40Gbps 20 cm"),
    offer("versions", "Кабель USB3.2/2.0 20 cm"),
    offer("compat", "Кабель USB4, совместим с USB3.2 20Gb 20 cm"),
    offer("russian-compat", "Кабель USB4, совместимость USB3.2 20Gb 20 cm"),
    offer("english-compat", "Кабель USB4 compatible with USB3.2 20Gb 20 cm"),
    offer("speeds", "Кабель USB-C 20Gbps или 40Gbps 20 cm"),
    offer("range", "Кабель USB-C 20–40Gbps 20 cm"),
    offer("suffix", "Кабель USB-C 20Gb памяти 20 cm"),
  ];
  expect(rank(cable, unknown)).toEqual(["empty", "code", "multiple", "versions", "compat", "russian-compat", "english-compat", "speeds", "range", "suffix"]);
});
test("заголовок USB4 и 40Gbps остаётся подсказкой отбора, не свойством карточки или сертификатом", () => {
  const card = offer("hint", "Кабель USB4 40Gbps 20 cm");
  expect(rank(cable, [card])).toEqual(["hint"]);
  const result = verify({ ...cable, variantRequirements: { ...cable.variantRequirements, certification: "usb_if" } }, card, card, null);
  expect(result.status).toBe("insufficient_data");
  expect(result.offer.variantDetails?.speedGbps).toBeNull();
  expect(result.offer.variantDetails?.usb4).toBeNull();
  expect(result.proof).toBeNull();
});
test("известные скорость и стандарт обязательны, неопределённые остаются после точных", () => {
  const details = { lengthMm: 200, speedGbps: 40, usb4: true, connectors: ["usb_c_male", "usb_c_male"] as ["usb_c_male", "usb_c_male"], evidence: [] };
  expect(rank(cable, [offer("1", "Кабель"), offer("2", "Кабель", { variantDetails: details }), offer("3", "Кабель", { variantDetails: { ...details, speedGbps: 20 } }), offer("4", "Кабель", { variantDetails: { ...details, usb4: false } })])).toEqual(["2", "1"]);
});
test("строго проверяет изолированные обозначения до чтения", () => {
  expect(validSelection({ kind: "accessory", models: [] })).toBe(true);
  expect(validSelection({ kind: "product", models: ["Acme AX100", "Example BX200"] })).toBe(true);
  for (const invalid of [null, { kind: "product", models: [], extra: true }, { kind: "product", models: [""] }, { kind: "product", models: ["Acme AX100", "ACME AX-100"] }, { kind: "product", models: ["A", "B", "C"] }, { kind: "product", models: ["x".repeat(201)] }, { kind: "product", models: ["Acme\nAX100"] }, { kind: "product", models: ["https://example.invalid/model"] }, { kind: "product", models: ["site:example.invalid AX100"] }]) expect(validSelection(invalid)).toBe(false);
});
test("длина принимает десятичную запятую, но не перечни или диапазоны", () => {
  expect(parseLengthMm("0,25 м")).toBe(250);
  expect(parseLengthMm("20 cm")).toBe(200);
  expect(parseLengthMm("200 мм")).toBe(200);
  expect(parseLengthMm("20–100 см")).toBeNull();
  expect(parseLengthMm("20 см или 1 м")).toBeNull();
});
