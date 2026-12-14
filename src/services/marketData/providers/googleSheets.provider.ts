import fs from 'fs';
import path from 'path';
import { JWT } from 'google-auth-library';
import { env } from '../../../config/env.js';
import {
  MarketDataProvider,
  MarketStockQuote,
  ProviderHistoryResponse,
  StockHistoryPoint,
  StockHistoryTimeframe,
} from '../types.js';

const SHEETS_READONLY_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const SHEETS_ERROR_TOKENS = new Set([
  '',
  '-',
  'n/a',
  '#n/a',
  '#loading...',
  'loading...',
  '#ref!',
  '#value!',
  '#div/0!',
  '#name?',
  '#error!',
]);

function parseTextCell(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text || SHEETS_ERROR_TOKENS.has(text.toLowerCase())) {
    return null;
  }
  return text;
}

function parseNumericCell(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  const text = String(value).trim();
  if (!text || SHEETS_ERROR_TOKENS.has(text.toLowerCase())) {
    return null;
  }
  const normalized = text.replace(/,/g, '').replace(/%$/, '');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeTicker(value: unknown): string | null {
  const text = parseTextCell(value);
  if (!text) return null;
  const cleaned = text.toUpperCase().replace(/^IDX:/, '').replace(/\.JK$/, '').trim();
  return cleaned || null;
}

function parseChangePct(value: unknown): number | null {
  const num = parseNumericCell(value);
  if (num === null) return null;

  // Our Google Apps Script formula writes `GOOGLEFINANCE(...,"changepct")/100`
  // so Sheets UNFORMATTED_VALUE returns a decimal fraction (e.g., 0.0125 => 1.25%).
  // If a sheet stores raw percentage points instead (e.g., 1.25 or -2.4), detect safely:
  // IDX daily auto-rejection limit is <= 35% (0.35 as decimal).
  if (typeof value === 'number' && Math.abs(num) <= 0.5) {
    return Number((num * 100).toFixed(2));
  }
  return Number(num.toFixed(2));
}

function parseMarketCapIdr(value: unknown): number | null {
  const num = parseNumericCell(value);
  if (num === null || num < 0) return null;

  // Apps Script divides marketcap by 1e12 (Trillion IDR), e.g., 727.32.
  // If raw IDR is stored directly (> 1_000_000), keep as IDR.
  if (num <= 1_000_000) {
    return Math.round(num * 1_000_000_000_000);
  }
  return Math.round(num);
}

function parseHistorySeries(value: unknown): number[] {
  if (value === null || value === undefined) return [];
  const raw = String(value).trim();
  if (!raw || SHEETS_ERROR_TOKENS.has(raw.toLowerCase())) return [];

  // Prefer pipe-delimited (safe for Indonesian comma decimals), fallback to semicolon or comma
  const usesPipe = raw.includes('|');
  const usesSemicolon = !usesPipe && raw.includes(';');
  const delimiter = usesPipe ? '|' : usesSemicolon ? ';' : ',';

  const result: number[] = [];
  for (const token of raw.split(delimiter)) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    // Normalize Indonesian decimal comma when pipe/semicolon delimited (e.g. "9150,5" -> "9150.5")
    const normalized =
      usesPipe || usesSemicolon
        ? trimmed.replace(/\.(?=\d{3}(?:[.,]|$))/g, '').replace(',', '.')
        : trimmed;
    const num = Number(normalized);
    if (Number.isFinite(num) && num > 0) {
      result.push(num);
    }
  }
  return result;
}

function parseSheetsDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;

  // Google Sheets serial date number (days since 1899-12-30)
  if (typeof value === 'number' && Number.isFinite(value) && value > 20000 && value < 80000) {
    const ms = Date.UTC(1899, 11, 30) + Math.round(value) * 86_400_000;
    return new Date(ms).toISOString().slice(0, 10);
  }

  const text = parseTextCell(value);
  if (!text) return null;

  // Already YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    return text.slice(0, 10);
  }

  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

function getCutoffDateForTimeframe(timeframe: StockHistoryTimeframe): string | null {
  if (timeframe === 'ALL') return null;
  const daysMap: Record<Exclude<StockHistoryTimeframe, 'ALL'>, number> = {
    '1W': 7,
    '1M': 30,
    '3M': 90,
    '6M': 180,
    '1Y': 365,
  };
  const cutoff = new Date(Date.now() - daysMap[timeframe] * 86_400_000);
  return cutoff.toISOString().slice(0, 10);
}

function filterPointsByTimeframe(
  points: StockHistoryPoint[],
  timeframe: StockHistoryTimeframe
): StockHistoryPoint[] {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const cutoff = getCutoffDateForTimeframe(timeframe);
  if (!cutoff) return sorted;

  const filtered = sorted.filter((p) => p.date >= cutoff);
  if (filtered.length >= 2) return filtered;

  // Ensure at least 2 points when weekly granularity has fewer points in a short timeframe like 1W
  return sorted.slice(-Math.min(sorted.length, 4));
}

function buildWeeklyHistoryFromSeries(
  closes: number[],
  livePrice: number | null | undefined
): StockHistoryPoint[] {
  const valid = closes.filter((n) => Number.isFinite(n) && n > 0);
  if (valid.length === 0) return [];

  const series =
    livePrice !== null && livePrice !== undefined && valid[valid.length - 1] !== livePrice
      ? [...valid, livePrice]
      : valid;

  // Anchor last point to most recent weekday (Mon-Fri)
  const endDate = new Date();
  const dow = endDate.getUTCDay();
  if (dow === 0) endDate.setUTCDate(endDate.getUTCDate() - 2);
  else if (dow === 6) endDate.setUTCDate(endDate.getUTCDate() - 1);

  const points: StockHistoryPoint[] = [];
  const total = series.length;
  for (let i = 0; i < total; i++) {
    const weeksAgo = total - 1 - i;
    const d = new Date(endDate.getTime() - weeksAgo * 7 * 86_400_000);
    points.push({
      date: d.toISOString().slice(0, 10),
      open: null,
      high: null,
      low: null,
      close: series[i],
      volume: null,
    });
  }
  return points;
}

interface GoogleSheetsValuesResponse {
  range?: string;
  majorDimension?: string;
  values?: unknown[][];
}

export class GoogleSheetsMarketProvider implements MarketDataProvider {
  private static readonly SPREADSHEET_ID = '1liBw30enwQU7-kc83Ip5EzXJxM9v_akzQjyqtPVYqWc';
  private static readonly WATCHLIST_RANGE = 'Sheet1!A2:O';
  private static readonly HISTORY_RANGE = 'History!A2:G';

  readonly name = 'google_sheets';
  readonly delayedMinutes = 15;

  private jwtClient: JWT | null = null;

  private getJwtClient(): JWT {
    if (this.jwtClient) return this.jwtClient;

    const rawPath = env.marketData.googleSheets.credentialsPath;
    if (!rawPath) {
      throw new Error(
        'Missing GOOGLE_SPREADHSHEET_CREDENTIALS (or GOOGLE_SPREADSHEET_CREDENTIALS) in backend .env'
      );
    }

    const resolvedPath = path.isAbsolute(rawPath)
      ? rawPath
      : path.resolve(process.cwd(), rawPath);

    if (!fs.existsSync(resolvedPath)) {
      throw new Error(`Google Service Account file not found at: ${resolvedPath}`);
    }

    const rawJson = JSON.parse(fs.readFileSync(resolvedPath, 'utf8')) as {
      type?: string;
      client_email?: string;
      private_key?: string;
    };

    if (rawJson.type !== 'service_account' || !rawJson.client_email || !rawJson.private_key) {
      throw new Error(
        `Invalid Service Account JSON at ${resolvedPath}: expected type "service_account" with client_email and private_key (got type "${rawJson.type || 'unknown'}")`
      );
    }

    this.jwtClient = new JWT({
      email: rawJson.client_email,
      key: rawJson.private_key,
      scopes: [SHEETS_READONLY_SCOPE],
    });
    return this.jwtClient;
  }

  async fetchAllQuotes(): Promise<MarketStockQuote[]> {
    const client = this.getJwtClient();
    const { token: accessToken } = await client.getAccessToken();

    if (!accessToken) {
      throw new Error(
        'Failed to obtain Google OAuth access token. Verify Service Account credentials.'
      );
    }

    const encodedRange = encodeURIComponent(GoogleSheetsMarketProvider.WATCHLIST_RANGE);
    const url =
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(GoogleSheetsMarketProvider.SPREADSHEET_ID)}` +
      `/values/${encodedRange}?valueRenderOption=UNFORMATTED_VALUE`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12_000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(
        `Google Sheets API error (${response.status}): ${errText.slice(0, 300) || response.statusText}`
      );
    }

    const payload = (await response.json()) as GoogleSheetsValuesResponse;
    const rows = Array.isArray(payload.values) ? payload.values : [];
    const nowIso = new Date().toISOString();
    const quotes: MarketStockQuote[] = [];

    for (const row of rows) {
      if (!Array.isArray(row) || row.length === 0) continue;

      const ticker = normalizeTicker(row[0]);
      if (!ticker) continue;

      const price = parseNumericCell(row[2]);

      quotes.push({
        ticker,
        exchange: 'IDX',
        name: parseTextCell(row[1]),
        currency: 'IDR',
        price,
        changePct: parseChangePct(row[3]),
        open: parseNumericCell(row[4]),
        high: parseNumericCell(row[5]),
        low: parseNumericCell(row[6]),
        prevClose: parseNumericCell(row[7]),
        volume: parseNumericCell(row[8]),
        high52w: parseNumericCell(row[9]),
        low52w: parseNumericCell(row[10]),
        marketCapIdr: parseMarketCapIdr(row[11]),
        pe: parseNumericCell(row[12]),
        eps: parseNumericCell(row[13]),
        history52w: parseHistorySeries(row[14]),
        isStale: price === null,
        quoteUpdatedAt: price !== null ? nowIso : null,
      });
    }

    return quotes;
  }

  /**
   * Fetches historical OHLCV points for a specific ticker:
   * 1) Checks optional `History!A2:G` tab (columns: Ticker | Date | Open | High | Low | Close | Volume)
   * 2) Automatically falls back to the ticker's `history52w` weekly close series from `Sheet1!O`
   */
  async fetchTickerHistory(
    ticker: string,
    timeframe: StockHistoryTimeframe,
    quoteFallback?: MarketStockQuote | null
  ): Promise<ProviderHistoryResponse> {
    const targetTicker = ticker.toUpperCase().trim();

    try {
      const client = this.getJwtClient();
      const { token: accessToken } = await client.getAccessToken();

      if (accessToken) {
        const encodedRange = encodeURIComponent(GoogleSheetsMarketProvider.HISTORY_RANGE);
        const url =
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(GoogleSheetsMarketProvider.SPREADSHEET_ID)}` +
          `/values/${encodedRange}?valueRenderOption=UNFORMATTED_VALUE`;

        const response = await fetch(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(10_000),
        });

        if (response.ok) {
          const payload = (await response.json()) as GoogleSheetsValuesResponse;
          const rows = Array.isArray(payload.values) ? payload.values : [];
          const dailyPoints: StockHistoryPoint[] = [];

          for (const row of rows) {
            if (!Array.isArray(row) || row.length < 6) continue;
            const rowTicker = normalizeTicker(row[0]);
            if (rowTicker !== targetTicker) continue;

            const date = parseSheetsDate(row[1]);
            const close = parseNumericCell(row[5]);
            if (!date || close === null) continue;

            dailyPoints.push({
              date,
              open: parseNumericCell(row[2]),
              high: parseNumericCell(row[3]),
              low: parseNumericCell(row[4]),
              close,
              volume: parseNumericCell(row[6]),
            });
          }

          if (dailyPoints.length >= 2) {
            return {
              interval: 'daily',
              points: filterPointsByTimeframe(dailyPoints, timeframe),
              warning: null,
            };
          }
        }
      }
    } catch {
      // Optional `History` tab may not exist yet — fall through gracefully to Sheet1!O weekly series
    }

    // Fallback to weekly 52W series stored in Sheet1 Column O
    if (quoteFallback && quoteFallback.history52w.length >= 2) {
      const weeklyPoints = buildWeeklyHistoryFromSeries(
        quoteFallback.history52w,
        quoteFallback.price
      );
      return {
        interval: 'weekly',
        points: filterPointsByTimeframe(weeklyPoints, timeframe),
        warning: null,
      };
    }

    return {
      interval: 'daily',
      points: [],
      warning:
        'No historical series found for this ticker yet. Add column O (History 52W) or a History tab (Ticker, Date, Open, High, Low, Close, Volume) in Google Sheets, or switch MARKET_DATA_PROVIDER.',
    };
  }
}
