export type Source = "dns" | "yandex_market" | "ozon";
export type Registry = "usb_if" | "thunderbolt";
export type ReadSource = Source | Registry;
export type Evidence = { field: string; value: string; url: string; checkedAt: string };
export type Requirement = { field: string; value: string };
export type Connector = "usb_c_male" | "usb_c_female" | "other";
export type VariantRequirements = {
  lengthMm?: { min: number; max: number };
  speedGbps?: number;
  connectors?: [Connector, Connector];
  usb4?: boolean;
  certification?: Registry | "either";
};
export type VariantDetails = {
  lengthMm: number | null;
  speedGbps: number | null;
  connectors: [Connector, Connector] | null;
  usb4: boolean | null;
  evidence: Evidence[];
};
export type Selection = { kind: "product" | "accessory"; models: string[] };
export type AlternativePolicy = {
  brand: string;
  category: string;
  exactText: string;
  widerText: string;
  kind: "descriptive" | "coded";
  pack?: { field: string; value: number; unit: "ml" | "g" };
  allowPack: boolean;
  allowBrand: boolean;
  replacementModel?: string;
};
export type ProductMatch = (
  | { kind: "exact" | "unknown" | "excluded" }
  | { kind: "pack" | "brand"; requested: string; actual: string }
) & { quantity?: { value: number; unit: "ml" | "g" }; evidence: Evidence[] };
export type Query = ({ text: string; url?: never; selection?: Selection } | { url: string; text?: string; selection?: never }) & {
  city: string;
  sources?: Source[];
  requirements: Requirement[];
  variantRequirements?: VariantRequirements;
  alternatives?: AlternativePolicy;
  dnsDetails?: { stock?: boolean; history?: boolean };
};

export interface Offer {
  source: Source;
  url: string;
  title: string;
  productId: string | null;
  sku: string | null;
  model: string | null;
  manufacturer: string | null;
  article: string | null;
  variant: string | null;
  variantDetails?: VariantDetails;
  sellerId: string | null;
  offerId: string | null;
  city: string | null;
  priceKopecks: number | null;
  conditionalPrice: { kopecks: number; condition: string } | null;
  feeKopecks: number | null;
  inStock: boolean | null;
  orderable: boolean | null;
  checkedAt: string;
  evidence: Evidence[];
}

export type OfferRef = {
  source: Source;
  url: string;
  city: string;
  productId?: string | null;
  sku?: string | null;
  offerId?: string | null;
  sellerId?: string | null;
  variant?: string | null;
  guid?: string | null;
  article?: string | null;
  cityId?: string | null;
  storeId?: string | null;
};

export type SourceStatus = "candidates" | "empty" | "blocked" | "manual_check" | "unrecognized" | "technical_error";
export type StopReason = "origin_changed" | "generation_changed" | "ownership_lost" | "target_lost" | "permission_lost" | "denied" | "cancelled" | "uncertain_outcome" | "unsupported";
export type PageIdentity = {
  targetId: string;
  pageId: number;
  browserGeneration: string;
  origin: string;
};
export type PausedPage = {
  identity: PageIdentity;
  request: PageRead;
  reason: "login" | "captcha";
  checkedAt: string;
  evidence: Evidence[];
};
export type ReadFailure = {
  status: "blocked" | "unrecognized" | "technical_error";
  reason: string;
};
export type PageResult<T extends PageData = PageData> =
  | { status: "ok"; data: T; identity: PageIdentity; checkedAt: string; url?: string }
  | { status: "paused"; paused: PausedPage }
  | { status: "stopped"; reason: StopReason; evidence: Evidence[] }
  | ReadFailure;
export type ReadResult = { status: "ok"; body: string; url: string; checkedAt: string } | ReadFailure;

export type PublicRead = {
  source: Exclude<ReadSource, "dns">;
  operation: "search" | "card" | "certification";
  url: string;
};

export interface Listing {
  source: Source;
  status: SourceStatus;
  offers: Offer[];
  page: number;
  hasNextPage: boolean;
  checkedAt: string;
  reasons: string[];
  evidence: Evidence[];
  paused?: PausedPage;
  stopped?: { reason: StopReason; evidence: Evidence[] };
  // Только адаптер после сверки с адресом транспорта, не признак из страницы
  openedCard?: Offer;
}
export type CardResult = {
  status: "ok";
  offer: Offer;
} | ReadFailure | { status: "paused"; paused: PausedPage } | { status: "stopped"; reason: StopReason; evidence: Evidence[] };
export type DnsDetails = {
  status: "ok";
  productId: string;
  guid: string | null;
  article: string | null;
  city: string | null;
  cityId: string | null;
  stores: {
    storeId: string;
    name: string;
    maxCount: number | null;
    maxCountWithWrapped: number | null;
    displayCount: number | null;
    onOrder: boolean | null;
  }[];
  storesComplete: boolean;
  weeklyPrices: { week: string; averageKopecks: number }[] | null;
  evidence: Evidence[];
  reasons: string[];
} | ReadFailure | { status: "paused"; paused: PausedPage } | { status: "stopped"; reason: StopReason; evidence: Evidence[] };
export type RegistryProof = {
  status: "confirmed" | "not_found" | "unavailable" | "mismatch";
  registry: Registry;
  url: string;
  resultId: string | null;
  searchKey: string;
  manufacturer: string | null;
  model: string | null;
  article: string | null;
  lengthMm: number | null;
  usb4: boolean | null;
  speedGbps: number | null;
  evidence: Evidence[];
} | { status: "paused"; paused: PausedPage } | { status: "stopped"; reason: StopReason; evidence: Evidence[] };

export type PageData = Listing | CardResult | DnsDetails | RegistryProof;
export type PageOperation =
  | { source: Source; operation: "search" | "card" }
  | { source: "dns"; operation: "dns_details" }
  | { source: Registry; operation: "certification" };
// Адаптер передаёт доверенный модульный String.raw без подстановок и замыканий
// Функция проверяет буквальный origin до чтения и перед возвратом
// Возврат: { origin, status: "ok" | "login" | "captcha" | "dialog", data }
// Декодер проверяет форму разрешённых товарных полей и возвращает PageData
// Данные пользователя и страницы не выбирают код, замыкания и подстановки запрещены
export type PageRead<T extends PageData = PageData> = PageOperation & {
  url: string;
  extractor: string;
  decode: (fields: unknown) => T;
  identity?: PageIdentity;
  // Обозначение конкретного точного запроса, не всего списка финалистов
  exactModel?: string;
  // Явный согласованный бренд только первой страницы точного поиска Ozon
  ozonBrand?: string;
};
export type Tool = Record<string, (args: Record<string, unknown>) => Promise<unknown>>;
export interface ShoppingIO {
  readPublic(request: PublicRead): Promise<ReadResult>;
  readPage<T extends PageData>(request: PageRead<T>): Promise<PageResult<T>>;
  resumePage(paused: PausedPage): Promise<PageResult>;
}

export interface VerifiedOffer {
  offer: Offer;
  status: "confirmed" | "rejected" | "insufficient_data";
  reasons: string[];
  proof: RegistryProof | null;
  dnsDetails?: DnsDetails;
  priceChanged: boolean;
  alternative?: { kind: "pack" | "brand"; requested: string; actual: string; evidence: Evidence[] };
  quantity?: { value: number; unit: "ml" | "g" };
  unitPrice?: { unit: "l" | "kg"; kopecks: number | null; conditionalKopecks: number | null };
}
export interface Comparison {
  offers: VerifiedOffer[];
  available: VerifiedOffer[];
  lowestPrice: VerifiedOffer[];
  lowestTotal: VerifiedOffer[];
  totalComparable: boolean;
  alternatives?: VerifiedOffer[];
}
export type SourceCoverage = {
  source: Source;
  status: SourceStatus;
  pages: number;
  candidates: number;
  checkedCards: number;
  limited: boolean;
  expanded?: boolean;
  reasons: string[];
  checkedAt: string;
};
export type ShoppingResult = {
  query: Query;
  comparison: Comparison;
  coverage: SourceCoverage[];
  state: "complete" | "paused" | "stopped";
  pause: { source: ReadSource; url: string; reason: "login" | "captcha" } | null;
  stop: { reason: StopReason; evidence: Evidence[] } | null;
};
