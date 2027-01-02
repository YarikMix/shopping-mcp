import { expect, test } from "bun:test";
import { compare, sameOffer } from "../src/compare.ts";
import type { Offer, Query, VerifiedOffer } from "../src/types.ts";
import * as verifyModule from "../src/verify.ts";
const { verifyProduct } = verifyModule;

function offer(overrides: Partial<Offer> = {}): Offer {
  return {
    source: "ozon", url: "https://www.ozon.ru/product/cable-123/", title: "Кабель",
    productId: "123", sku: "sku-123", model: "C20", manufacturer: "Example",
    article: "C20", variant: "20 см", sellerId: "seller-a", offerId: "offer-a",
    city: "Москва", priceKopecks: 10000, conditionalPrice: null, feeKopecks: 0,
    inStock: true, orderable: true, checkedAt: "2027-01-01T00:00:00Z", evidence: [],
    ...overrides,
  };
}

function verified(value: Offer, status: VerifiedOffer["status"] = "confirmed"): VerifiedOffer {
  return { offer: value, status, reasons: [], proof: null, priceChanged: false };
}

test("twoSellersOneSku: разные продавцы не объединяются", () => {
  const first = offer();
  const second = offer({ sellerId: "seller-b", offerId: "offer-b" });
  expect(sameOffer(first, second)).toBe(false);
  expect(compare([verified(first), verified(second)]).offers.map(item => item.offer.sellerId))
    .toEqual(["seller-a", "seller-b"]);
});

test("unknownFee: неизвестный сбор исключает вывод о минимальном итоге", () => {
  const result = compare([verified(offer({ feeKopecks: null })), verified(offer({ sellerId: "b", priceKopecks: 12000 }))]);
  expect(result.lowestTotal).toEqual([]);
  expect(result.totalComparable).toBe(false);
  expect(result.lowestPrice.map(item => item.offer.priceKopecks)).toEqual([10000]);
});

test("cardPriceOnly: условная цена не подменяет неизвестную обычную", () => {
  const result = compare([verified(offer({ priceKopecks: null, conditionalPrice: { kopecks: 5000, condition: "Карта магазина" } }))]);
  expect(result.lowestPrice).toEqual([]);
  expect(result.lowestTotal).toEqual([]);
});

test("missingStock: неизвестное наличие не даёт подтверждённое доступное предложение", () => {
  const result = compare([verified(offer({ inStock: null }))]);
  expect(result.available).toEqual([]);
  expect(result.lowestTotal).toEqual([]);
  expect(result.offers[0].offer.inStock).toBeNull();
});

test("идентичность требует продавца, варианта и товарной привязки", () => {
  expect(sameOffer(offer(), offer())).toBe(true);
  expect(sameOffer(offer(), offer({ priceKopecks: 9000 }))).toBe(true);
  expect(sameOffer(offer(), offer({ variant: "25 см" }))).toBe(false);
  expect(sameOffer(offer(), offer({ sku: null }))).toBeNull();
  expect(sameOffer(offer(), offer({ sellerId: null }))).toBeNull();
  expect(sameOffer(offer(), offer({ source: "dns" }))).toBe(false);
  expect(sameOffer(offer(), offer({ model: "C25" }))).toBe(false);
});

test("сборы, равные цены и исключённые предложения учитываются без изменения входа", () => {
  const first = verified(offer({ priceKopecks: 9000, feeKopecks: 3000 }));
  const second = verified(offer({ sellerId: "b", priceKopecks: 10000, feeKopecks: 0 }));
  const third = verified(offer({ sellerId: "c", priceKopecks: 10000, feeKopecks: 0 }));
  const rejected = verified(offer({ priceKopecks: 1 }), "rejected");
  const result = compare([first, second, third, rejected]);
  expect(result.lowestTotal).toEqual([second, third]);
  expect(result.lowestPrice).toEqual([first]);
  expect(result.totalComparable).toBe(true);
  expect(first.offer.priceKopecks).toBe(9000);
  expect(result.offers).toEqual([first, second, third, rejected]);
});

test("нет заказа, цены или подтверждения — нет ценового победителя", () => {
  for (const value of [verified(offer({ orderable: false })), verified(offer({ orderable: null })), verified(offer(), "insufficient_data"), verified(offer({ priceKopecks: null }))]) {
    expect(compare([value]).lowestTotal).toEqual([]);
  }
  expect(compare([]).totalComparable).toBe(false);
});

const syrup: Query = { text: "сироп Barline Ваниль 375 мл", city: "Москва", selection: { kind: "product", models: ["Barline Ваниль"] }, requirements: [{ field: "вкус", value: "Ваниль" }, { field: "объем", value: "375 мл" }], alternatives: { brand: "Barline", category: "сироп", exactText: "сироп Barline Ваниль 375 мл", widerText: "сироп Ваниль", kind: "descriptive", pack: { field: "объем", value: 375, unit: "ml" }, allowPack: true, allowBrand: true } };
function syrupOffer(brand: string, pack: string, patch: Partial<Offer> = {}): Offer {
  return offer({ title: `${brand} Сироп Ваниль ${pack}`, manufacturer: brand, model: null, article: null, variant: pack, ...patch });
}
function checkedSyrup(brand: string, pack: string, patch: Partial<Offer> = {}): VerifiedOffer {
  const card = syrupOffer(brand, pack, patch);
  return verifyProduct(syrup, card, card, null);
}

test("приоритет фасовки не меняет минимумы исходного товара", () => {
  const brand = checkedSyrup("Rioba", "375 мл");
  const litre = checkedSyrup("Barline", "1 л");
  const exact = checkedSyrup("Barline", "375 мл");
  const result = compare([brand, litre]);
  expect(result.alternatives?.map(item => item.alternative?.kind)).toEqual(["pack", "brand"]);
  expect(result).toMatchObject({ available: [], lowestPrice: [], lowestTotal: [], totalComparable: false });
  expect(compare([brand, litre, exact]).available).toEqual([exact]);
  expect(compare([brand, litre, exact]).alternatives ?? []).toEqual([]);
  expect(compare([exact]).alternatives).toBeUndefined();
});

test("цены за единицу разделены и округляются только в конце", () => {
  const brand = checkedSyrup("Rioba", "375 мл", { priceKopecks: 10001, conditionalPrice: { kopecks: 9000, condition: "Карта магазина" }, feeKopecks: null });
  const result = compare([brand]);
  expect(result.alternatives?.[0].unitPrice).toEqual({ unit: "l", kopecks: 26669, conditionalKopecks: 24000 });
  expect(result.alternatives?.[0].offer.conditionalPrice?.condition).toBe("Карта магазина");
  expect(result.lowestTotal).toEqual([]);
  const conditional = checkedSyrup("Rioba", "375 мл", { priceKopecks: null, conditionalPrice: { kopecks: 9000, condition: "Карта" } });
  expect(compare([conditional]).alternatives?.[0].unitPrice).toEqual({ unit: "l", kopecks: null, conditionalKopecks: 24000 });
  const mass: Query = { ...syrup, text: "сироп Barline Ваниль 375 г", requirements: [{ field: "вкус", value: "Ваниль" }, { field: "масса", value: "375 г" }], alternatives: { ...syrup.alternatives!, exactText: "сироп Barline Ваниль 375 г", pack: { field: "масса", value: 375, unit: "g" } } };
  const card = syrupOffer("Barline", "500 г");
  const halfKg = compare([verifyProduct(mass, card, card, null)]).alternatives?.[0];
  expect(halfKg?.unitPrice).toEqual({ unit: "kg", kopecks: 20000, conditionalKopecks: null });
  const converted = syrupOffer("Barline", "0,5 кг");
  expect(compare([verifyProduct(mass, converted, converted, null)]).alternatives?.[0].unitPrice).toEqual({ unit: "kg", kopecks: 20000, conditionalKopecks: null });
  expect(compare([checkedSyrup("Barline", "1000 мл")]).alternatives?.[0].unitPrice).toEqual({ unit: "l", kopecks: 10000, conditionalKopecks: null });
  expect(compare([checkedSyrup("Barline", "375 г")]).alternatives ?? []).toEqual([]);
  expect(brand.unitPrice).toBeUndefined();
});

test("наблюдения идут после доступных внутри типа, конфликты не рекомендуются", () => {
  const observed = checkedSyrup("Barline", "1 л", { city: null });
  const available = checkedSyrup("Barline", "2 л");
  const brand = checkedSyrup("Rioba", "375 мл");
  expect(compare([observed, brand, available]).alternatives?.map(item => item.offer.variant)).toEqual(["2 л", "1 л", "375 мл"]);
  const listing = syrupOffer("Barline", "1 л");
  for (const card of [{ ...listing, sellerId: "other" }, { ...listing, manufacturer: "Rioba" }, { ...listing, inStock: false }, { ...listing, city: "Казань" }]) {
    const conflict = verifyProduct(syrup, listing, card, null);
    expect(compare([conflict]).alternatives ?? []).toEqual([]);
  }
});
