export interface MarketStockQuote {
  ticker: string;
  exchange: string;
  name: string | null;
  currency: string;
  price: number | null;
  changePct: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number | null;
  volume: number | null;
  high52w: number | null;
  low52w: number | null;
  marketCapIdr: number | null;
  pe: number | null;
  eps: number | null;
  history52w: number[];
  isStale: boolean;
  quoteUpdatedAt: string | null;
}

export interface MarketSnapshotMeta {
  provider: string;
  fetchedAt: string;
  delayedMinutes: number | null;
  fromCache: boolean;
  isStale: boolean;
  warning: string | null;
}

export interface MarketSnapshotResult extends MarketSnapshotMeta {
  quotes: MarketStockQuote[];
}

export type StockHistoryTimeframe = '1W' | '1M' | '3M' | '6M' | '1Y' | 'ALL';

export interface StockHistoryPoint {
  date: string; // YYYY-MM-DD
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
}

export interface StockHistorySummary {
  startPrice: number | null;
  endPrice: number | null;
  changeAmount: number | null;
  changePct: number | null;
  periodHigh: number | null;
  periodLow: number | null;
  avgVolume: number | null;
}

export interface StockHistoryResult {
  ticker: string;
  exchange: string;
  currency: string;
  timeframe: StockHistoryTimeframe;
  interval: 'daily' | 'weekly';
  provider: string;
  fetchedAt: string;
  fromCache: boolean;
  warning: string | null;
  points: StockHistoryPoint[];
  summary: StockHistorySummary;
}

export interface ProviderHistoryResponse {
  interval: 'daily' | 'weekly';
  points: StockHistoryPoint[];
  warning?: string | null;
}

export interface MarketDataProvider {
  readonly name: string;
  readonly delayedMinutes: number | null;
  fetchAllQuotes(): Promise<MarketStockQuote[]>;
  fetchTickerHistory?(
    ticker: string,
    timeframe: StockHistoryTimeframe,
    quoteFallback?: MarketStockQuote | null
  ): Promise<ProviderHistoryResponse>;
}
