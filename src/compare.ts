import type { Comparison, Offer, VerifiedOffer } from "./types.ts";

export function sameOffer(listing: Offer, card: Offer): boolean | null {
  if (listing.source !== card.source) return false;
  let incomplete = false;
  for (const key of ["productId", "sku", "model", "manufacturer", "article", "variant", "sellerId", "offerId"] as const) {
    const left = listing[key];
    const right = card[key];
    if (left !== null && right !== null && left !== right) return false;
    if ((left === null) !== (right === null)) incomplete = true;
  }
  if (incomplete || listing.sellerId === null || listing.variant === null) return null;
  if (listing.productId === null && listing.sku === null) return null;
  return true;
}

function cheapest(offers: VerifiedOffer[], total: boolean): VerifiedOffer[] {
  let minimum = Infinity;
  const winners: VerifiedOffer[] = [];
  for (const item of offers) {
    const { priceKopecks, feeKopecks } = item.offer;
    if (priceKopecks === null || (total && feeKopecks === null)) continue;
    const price = priceKopecks + (total ? feeKopecks! : 0);
    if (price < minimum) {
      minimum = price;
      winners.length = 0;
    }
    if (price === minimum) winners.push(item);
  }
  return winners;
}

export function compare(offers: VerifiedOffer[]): Comparison {
  const available = offers.filter(item => !item.alternative && item.status === "confirmed" && item.offer.inStock === true && item.offer.orderable === true);
  const totalComparable = available.length > 0 && available.every(item => item.offer.priceKopecks !== null && item.offer.feeKopecks !== null);
  const alternatives: VerifiedOffer[] = [];
  if (!available.length) {
    for (const kind of ["pack", "brand"] as const) {
      for (const status of ["confirmed", "insufficient_data"] as const) {
        for (const item of offers) {
          if (item.alternative?.kind !== kind || item.status !== status || item.offer.inStock === false || item.offer.orderable === false) continue;
          if (!item.quantity) { alternatives.push(item); continue; }
          const { value, unit } = item.quantity;
          alternatives.push({
            ...item,
            unitPrice: {
              unit: unit === "ml" ? "l" : "kg",
              kopecks: item.offer.priceKopecks === null ? null : Math.round(item.offer.priceKopecks * 1000 / value),
              conditionalKopecks: item.offer.conditionalPrice === null ? null : Math.round(item.offer.conditionalPrice.kopecks * 1000 / value),
            },
          });
        }
      }
    }
  }
  return {
    offers,
    available,
    lowestPrice: cheapest(available, false),
    lowestTotal: totalComparable ? cheapest(available, true) : [],
    totalComparable,
    ...(alternatives.length ? { alternatives } : {}),
  };
}
