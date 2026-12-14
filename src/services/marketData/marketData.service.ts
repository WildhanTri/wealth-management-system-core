import { env } from '../../config/env.js';
import { GoogleSheetsMarketProvider } from './providers/googleSheets.provider.js';
import {
  MarketDataProvider,
  MarketSnapshotMeta,
  MarketSnapshotResult,
  MarketStockQuote,
  StockHistoryPoint,
  StockHistoryResult,
  StockHistorySummary,
  StockHistoryTimeframe,
} from './types.js';

function computeHistorySummary(points: StockHistoryPoint[]): StockHistorySummary {
  if (points.length === 0) {
    return {
      startPrice: null,
      endPrice: null,
      changeAmount: null,
      changePct: null,
      periodHigh: null,
      periodLow: null,
      avgVolume: null,
    };
  }

  const startPrice = points[0].close;
  const endPrice = points[points.length - 1].close;
  const changeAmount = Number((endPrice - startPrice).toFixed(2));
  const changePct =
    startPrice > 0 ? Number((((endPrice - startPrice) / startPrice) * 100).toFixed(2)) : null;

  let periodHigh = -Infinity;
  let periodLow = Infinity;
  let volumeSum = 0;
  let volumeCount = 0;

  for (const pt of points) {
    const hi = pt.high ?? pt.close;
    const lo = pt.low ?? pt.close;
    if (hi > periodHigh) periodHigh = hi;
    if (lo < periodLow) periodLow = lo;
    if (pt.volume !== null && pt.volume > 0) {
      volumeSum += pt.volume;
      volumeCount += 1;
    }
  }

  return {
    startPrice,
    endPrice,
    changeAmount,
    changePct,
    periodHigh: Number.isFinite(periodHigh) ? periodHigh : null,
    periodLow: Number.isFinite(periodLow) ? periodLow : null,
    avgVolume: volumeCount > 0 ? Math.round(volumeSum / volumeCount) : null,
  };
}

function createProvider(providerName: string): MarketDataProvider {
  switch (providerName) {
    case 'google_sheets':
      return new GoogleSheetsMarketProvider();
    default:
      console.warn(
        `[MarketData] Unsupported MARKET_DATA_PROVIDER="${providerName}", falling back to "google_sheets".`
      );
      return new GoogleSheetsMarketProvider();
  }
}

class MarketDataService {
  private provider: MarketDataProvider;
  private cachedSnapshot: MarketSnapshotResult | null = null;
  private cacheExpiresAt = 0;
  private lastValidByTicker = new Map<string, MarketStockQuote>();
  private inFlight: Promise<MarketSnapshotResult> | null = null;
  private historyCache = new Map<string, { data: StockHistoryResult; expiresAt: number }>();

  constructor() {
    this.provider = createProvider(env.marketData.provider);
  }

  private mergeWithLastKnownGood(incoming: MarketStockQuote[]): MarketStockQuote[] {
    return incoming.map((quote) => {
      const prev = this.lastValidByTicker.get(quote.ticker);

      // If fresh quote has a valid price, update last-known-good map (filling missing auxiliary fields from prev)
      if (quote.price !== null) {
        const merged: MarketStockQuote = {
          ...quote,
          name: quote.name ?? prev?.name ?? null,
          changePct: quote.changePct ?? prev?.changePct ?? null,
          open: quote.open ?? prev?.open ?? null,
          high: quote.high ?? prev?.high ?? null,
          low: quote.low ?? prev?.low ?? null,
          prevClose: quote.prevClose ?? prev?.prevClose ?? null,
          volume: quote.volume ?? prev?.volume ?? null,
          high52w: quote.high52w ?? prev?.high52w ?? null,
          low52w: quote.low52w ?? prev?.low52w ?? null,
          marketCapIdr: quote.marketCapIdr ?? prev?.marketCapIdr ?? null,
          pe: quote.pe ?? prev?.pe ?? null,
          eps: quote.eps ?? prev?.eps ?? null,
          history52w: quote.history52w.length >= 2 ? quote.history52w : prev?.history52w ?? [],
          isStale: false,
        };
        this.lastValidByTicker.set(quote.ticker, merged);
        return merged;
      }

      // Fresh quote returned null/error (e.g., GOOGLEFINANCE #N/A), fall back to last valid cached quote
      if (prev) {
        return {
          ...prev,
          name: quote.name ?? prev.name,
          isStale: true,
        };
      }

      return quote;
    });
  }

  async getAllQuotes(options?: { forceRefresh?: boolean }): Promise<MarketSnapshotResult> {
    const forceRefresh = Boolean(options?.forceRefresh);
    const now = Date.now();

    if (!forceRefresh && this.cachedSnapshot && now < this.cacheExpiresAt) {
      return {
        ...this.cachedSnapshot,
        fromCache: true,
      };
    }

    if (this.inFlight) {
      return this.inFlight;
    }

    this.inFlight = (async (): Promise<MarketSnapshotResult> => {
      try {
        const rawQuotes = await this.provider.fetchAllQuotes();
        const quotes = this.mergeWithLastKnownGood(rawQuotes);
        const fetchedAt = new Date().toISOString();

        const snapshot: MarketSnapshotResult = {
          provider: this.provider.name,
          fetchedAt,
          delayedMinutes: this.provider.delayedMinutes,
          fromCache: false,
          isStale: quotes.some((q) => q.isStale),
          warning: null,
          quotes,
        };

        this.cachedSnapshot = snapshot;
        this.cacheExpiresAt = Date.now() + env.marketData.cacheTtlSeconds * 1000;
        return snapshot;
      } catch (error: any) {
        const reason = error?.message || 'Market data provider unavailable';
        console.error(`[MarketData:${this.provider.name}] Fetch failed:`, reason);

        // Serve stale snapshot if we have previous cached data
        if (this.cachedSnapshot) {
          return {
            ...this.cachedSnapshot,
            fromCache: true,
            isStale: true,
            warning: `Using cached market data because live sync failed: ${reason}`,
            quotes: this.cachedSnapshot.quotes.map((q) => ({ ...q, isStale: true })),
          };
        }

        // Graceful degradation: still return valid structure so watchlist CRUD never crashes
        return {
          provider: this.provider.name,
          fetchedAt: new Date().toISOString(),
          delayedMinutes: this.provider.delayedMinutes,
          fromCache: false,
          isStale: true,
          warning: reason,
          quotes: [],
        };
      } finally {
        this.inFlight = null;
      }
    })();

    return this.inFlight;
  }

  async getQuotesMap(options?: { forceRefresh?: boolean }): Promise<{
    map: Map<string, MarketStockQuote>;
    meta: MarketSnapshotMeta;
  }> {
    const snapshot = await this.getAllQuotes(options);
    const map = new Map<string, MarketStockQuote>();
    for (const quote of snapshot.quotes) {
      map.set(quote.ticker, quote);
    }

    return {
      map,
      meta: {
        provider: snapshot.provider,
        fetchedAt: snapshot.fetchedAt,
        delayedMinutes: snapshot.delayedMinutes,
        fromCache: snapshot.fromCache,
        isStale: snapshot.isStale,
        warning: snapshot.warning,
      },
    };
  }

  async getTickerHistory(
    rawTicker: string,
    timeframe: StockHistoryTimeframe = '3M',
    options?: { forceRefresh?: boolean; quote?: MarketStockQuote | null }
  ): Promise<StockHistoryResult> {
    const ticker = rawTicker.toUpperCase().replace(/^IDX:/, '').replace(/\.JK$/, '').trim();
    const forceRefresh = Boolean(options?.forceRefresh);
    const cacheKey = `${ticker}:${timeframe}`;
    const now = Date.now();

    const cached = this.historyCache.get(cacheKey);
    if (!forceRefresh && cached && now < cached.expiresAt) {
      return {
        ...cached.data,
        fromCache: true,
      };
    }

    let quoteFallback = options?.quote ?? this.lastValidByTicker.get(ticker) ?? null;
    if (!quoteFallback) {
      const { map } = await this.getQuotesMap({ forceRefresh });
      quoteFallback = map.get(ticker) ?? null;
    }

    if (!this.provider.fetchTickerHistory) {
      return {
        ticker,
        exchange: quoteFallback?.exchange || 'IDX',
        currency: quoteFallback?.currency || 'IDR',
        timeframe,
        interval: 'daily',
        provider: this.provider.name,
        fetchedAt: new Date().toISOString(),
        fromCache: false,
        warning: `Active provider "${this.provider.name}" does not implement historical series yet.`,
        points: [],
        summary: computeHistorySummary([]),
      };
    }

    try {
      const providerRes = await this.provider.fetchTickerHistory(ticker, timeframe, quoteFallback);
      const result: StockHistoryResult = {
        ticker,
        exchange: quoteFallback?.exchange || 'IDX',
        currency: quoteFallback?.currency || 'IDR',
        timeframe,
        interval: providerRes.interval,
        provider: this.provider.name,
        fetchedAt: new Date().toISOString(),
        fromCache: false,
        warning: providerRes.warning ?? null,
        points: providerRes.points,
        summary: computeHistorySummary(providerRes.points),
      };

      this.historyCache.set(cacheKey, {
        data: result,
        expiresAt: Date.now() + env.marketData.cacheTtlSeconds * 1000,
      });
      return result;
    } catch (error: any) {
      const reason = error?.message || 'Failed to load historical series';
      if (cached) {
        return {
          ...cached.data,
          fromCache: true,
          warning: `Serving cached history because live fetch failed: ${reason}`,
        };
      }
      return {
        ticker,
        exchange: quoteFallback?.exchange || 'IDX',
        currency: quoteFallback?.currency || 'IDR',
        timeframe,
        interval: 'daily',
        provider: this.provider.name,
        fetchedAt: new Date().toISOString(),
        fromCache: false,
        warning: reason,
        points: [],
        summary: computeHistorySummary([]),
      };
    }
  }
}

export const marketDataService = new MarketDataService();
export * from './types.js';
