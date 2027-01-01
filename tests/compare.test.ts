import { expect, test } from "bun:test";
import { compare, sameOffer } from "../src/compare.ts";
import type { Offer, VerifiedOffer } from "../src/types.ts";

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
