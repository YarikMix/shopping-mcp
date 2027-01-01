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
  const available = offers.filter(item => item.status === "confirmed" && item.offer.inStock === true && item.offer.orderable === true);
  const totalComparable = available.length > 0 && available.every(item => item.offer.priceKopecks !== null && item.offer.feeKopecks !== null);
  return {
    offers,
    available,
    lowestPrice: cheapest(available, false),
    lowestTotal: totalComparable ? cheapest(available, true) : [],
    totalComparable,
  };
}
