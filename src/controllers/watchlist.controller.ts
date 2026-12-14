import { Request, Response } from 'express';
import { WatchlistItem } from '../models/WatchlistItem.js';
import {
  marketDataService,
  MarketStockQuote,
  StockHistoryTimeframe,
} from '../services/marketData/marketData.service.js';
import { sendSuccess, sendCreated, sendError } from '../utils/response.js';

const VALID_TIMEFRAMES = new Set<StockHistoryTimeframe>(['1W', '1M', '3M', '6M', '1Y', 'ALL']);

function parseTimeframe(raw: unknown): StockHistoryTimeframe {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return VALID_TIMEFRAMES.has(upper as StockHistoryTimeframe)
    ? (upper as StockHistoryTimeframe)
    : '3M';
}

function cleanTickerParam(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^IDX:/, '')
    .replace(/\.JK$/, '');
}

export type WatchlistPriceStatus =
  | 'below_buy_target'
  | 'above_sell_target'
  | 'in_range'
  | 'no_target'
  | 'unavailable';

function computePriceStatus(
  price: number | null | undefined,
  targetBuyPrice: number | null | undefined,
  targetSellPrice: number | null | undefined
): WatchlistPriceStatus {
  if (price === null || price === undefined) return 'unavailable';
  const hasBuy = targetBuyPrice !== null && targetBuyPrice !== undefined && targetBuyPrice > 0;
  const hasSell = targetSellPrice !== null && targetSellPrice !== undefined && targetSellPrice > 0;

  if (!hasBuy && !hasSell) return 'no_target';
  if (hasBuy && price <= targetBuyPrice) return 'below_buy_target';
  if (hasSell && price >= targetSellPrice) return 'above_sell_target';
  return 'in_range';
}

function serializeWatchlistItem(record: WatchlistItem, quote: MarketStockQuote | null) {
  const priceStatus = computePriceStatus(
    quote?.price,
    record.target_buy_price,
    record.target_sell_price
  );

  return {
    id: record.id,
    ticker: record.ticker,
    exchange: record.exchange || quote?.exchange || 'IDX',
    name: quote?.name || record.custom_name || record.ticker,
    customName: record.custom_name,
    targetBuyPrice: record.target_buy_price,
    targetSellPrice: record.target_sell_price,
    notes: record.notes,
    displayOrder: record.display_order ?? 0,
    priceStatus,
    quote: quote || null,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

export async function listWatchlist(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.id;
    const forceRefresh = req.query.refresh === 'true';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    const where: Record<string, any> = { is_deleted: false };
    if (userId) where.user_id = userId;

    const [items, { map: quotesMap, meta }] = await Promise.all([
      WatchlistItem.findAll({
        where,
        order: [
          ['display_order', 'ASC'],
          ['created_at', 'ASC'],
        ],
      }),
      marketDataService.getQuotesMap({ forceRefresh }),
    ]);

    let enriched = items.map((item) =>
      serializeWatchlistItem(item, quotesMap.get(item.ticker.toUpperCase()) || null)
    );

    if (search) {
      enriched = enriched.filter(
        (item) =>
          item.ticker.toLowerCase().includes(search) ||
          (item.name && item.name.toLowerCase().includes(search)) ||
          (item.notes && item.notes.toLowerCase().includes(search))
      );
    }

    const gainersCount = enriched.filter(
      (i) => i.quote?.changePct !== null && i.quote?.changePct !== undefined && i.quote.changePct > 0
    ).length;
    const losersCount = enriched.filter(
      (i) => i.quote?.changePct !== null && i.quote?.changePct !== undefined && i.quote.changePct < 0
    ).length;
    const buyZoneCount = enriched.filter((i) => i.priceStatus === 'below_buy_target').length;

    sendSuccess({
      res,
      message: 'Stock watchlist retrieved successfully',
      data: enriched,
      meta: {
        count: enriched.length,
        availableCatalogCount: quotesMap.size,
        gainersCount,
        losersCount,
        buyZoneCount,
        ...meta,
      },
    });
  } catch (error: any) {
    sendError({ res, message: error.message || 'Failed to retrieve watchlist' });
  }
}

export async function listMarketCatalog(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.id;
    const forceRefresh = req.query.refresh === 'true';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    const where: Record<string, any> = { is_deleted: false };
    if (userId) where.user_id = userId;

    const [userItems, snapshot] = await Promise.all([
      WatchlistItem.findAll({
        where,
        attributes: ['id', 'ticker'],
      }),
      marketDataService.getAllQuotes({ forceRefresh }),
    ]);

    const watchedMap = new Map<string, string>();
    for (const item of userItems) {
      watchedMap.set(item.ticker.toUpperCase(), item.id);
    }

    let catalog = snapshot.quotes.map((quote) => ({
      ...quote,
      inWatchlist: watchedMap.has(quote.ticker.toUpperCase()),
      watchlistItemId: watchedMap.get(quote.ticker.toUpperCase()) || null,
    }));

    if (search) {
      catalog = catalog.filter(
        (q) =>
          q.ticker.toLowerCase().includes(search) ||
          (q.name && q.name.toLowerCase().includes(search))
      );
    }

    sendSuccess({
      res,
      message: 'Market stock catalog retrieved successfully',
      data: catalog,
      meta: {
        count: catalog.length,
        provider: snapshot.provider,
        fetchedAt: snapshot.fetchedAt,
        delayedMinutes: snapshot.delayedMinutes,
        fromCache: snapshot.fromCache,
        isStale: snapshot.isStale,
        warning: snapshot.warning,
      },
    });
  } catch (error: any) {
    sendError({ res, message: error.message || 'Failed to retrieve market catalog' });
  }
}

export async function createWatchlistItem(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.id;
    const {
      ticker,
      exchange,
      customName,
      targetBuyPrice,
      targetSellPrice,
      notes,
      displayOrder,
    } = req.body;

    const existingActive = await WatchlistItem.findOne({
      where: {
        ...(userId ? { user_id: userId } : {}),
        ticker,
        is_deleted: false,
      },
    });

    if (existingActive) {
      sendError({
        res,
        statusCode: 409,
        message: `Stock ${ticker} is already in your watchlist`,
      });
      return;
    }

    const [{ map: quotesMap, meta }, existingCount] = await Promise.all([
      marketDataService.getQuotesMap(),
      WatchlistItem.count({
        where: {
          ...(userId ? { user_id: userId } : {}),
          is_deleted: false,
        },
      }),
    ]);

    const quote = quotesMap.get(ticker) || null;

    const item = await WatchlistItem.create({
      id: undefined as any,
      user_id: userId || null,
      ticker,
      exchange: exchange || quote?.exchange || 'IDX',
      custom_name: customName || quote?.name || null,
      target_buy_price: targetBuyPrice ?? null,
      target_sell_price: targetSellPrice ?? null,
      notes: notes ?? null,
      display_order: displayOrder !== undefined && displayOrder !== null ? displayOrder : existingCount,
      created_by: userId || 'user',
      updated_by: userId || 'user',
      is_active: true,
      is_deleted: false,
    });

    sendCreated({
      res,
      message: `${ticker} added to watchlist`,
      data: serializeWatchlistItem(item, quote),
      meta,
    });
  } catch (error: any) {
    sendError({ res, message: error.message || 'Failed to add stock to watchlist' });
  }
}

export async function updateWatchlistItem(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const {
      exchange,
      customName,
      targetBuyPrice,
      targetSellPrice,
      notes,
      displayOrder,
      isActive,
    } = req.body;

    const where: Record<string, any> = { id, is_deleted: false };
    if (userId) where.user_id = userId;

    const item = await WatchlistItem.findOne({ where });
    if (!item) {
      sendError({ res, statusCode: 404, message: 'Watchlist item not found' });
      return;
    }

    await item.update({
      exchange: exchange !== undefined ? exchange : item.exchange,
      custom_name: customName !== undefined ? customName : item.custom_name,
      target_buy_price: targetBuyPrice !== undefined ? targetBuyPrice : item.target_buy_price,
      target_sell_price: targetSellPrice !== undefined ? targetSellPrice : item.target_sell_price,
      notes: notes !== undefined ? notes : item.notes,
      display_order: displayOrder !== undefined ? displayOrder : item.display_order,
      is_active: isActive !== undefined ? isActive : item.is_active,
      updated_by: userId || 'user',
    });

    const { map: quotesMap, meta } = await marketDataService.getQuotesMap();
    const quote = quotesMap.get(item.ticker.toUpperCase()) || null;

    sendSuccess({
      res,
      message: 'Watchlist item updated successfully',
      data: serializeWatchlistItem(item, quote),
      meta,
    });
  } catch (error: any) {
    sendError({ res, message: error.message || 'Failed to update watchlist item' });
  }
}

export async function reorderWatchlistItems(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.id;
    const { itemIds } = req.body;

    if (Array.isArray(itemIds) && itemIds.length > 0) {
      await Promise.all(
        itemIds.map((id: string, index: number) =>
          WatchlistItem.update(
            { display_order: index, updated_by: userId || 'user' },
            {
              where: {
                id,
                ...(userId ? { user_id: userId } : {}),
                is_deleted: false,
              },
            }
          )
        )
      );
    }

    sendSuccess({
      res,
      message: 'Watchlist order updated successfully',
    });
  } catch (error: any) {
    sendError({ res, message: error.message || 'Failed to reorder watchlist' });
  }
}

export async function deleteWatchlistItem(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const where: Record<string, any> = { id, is_deleted: false };
    if (userId) where.user_id = userId;

    const item = await WatchlistItem.findOne({ where });
    if (!item) {
      sendError({ res, statusCode: 404, message: 'Watchlist item not found' });
      return;
    }

    await item.update({
      is_deleted: true,
      is_active: false,
      updated_by: userId || 'user',
    });

    sendSuccess({
      res,
      message: `${item.ticker} removed from watchlist`,
    });
  } catch (error: any) {
    sendError({ res, message: error.message || 'Failed to remove watchlist item' });
  }
}

export async function getStockDetail(req: Request, res: Response): Promise<void> {
  try {
    const ticker = cleanTickerParam(req.params.ticker);
    if (!ticker) {
      sendError({ res, statusCode: 400, message: 'Stock ticker is required' });
      return;
    }

    const userId = req.user?.id;
    const forceRefresh = req.query.refresh === 'true';
    const timeframe = parseTimeframe(req.query.timeframe);

    const [{ map: quotesMap, meta }, watchedRecord] = await Promise.all([
      marketDataService.getQuotesMap({ forceRefresh }),
      WatchlistItem.findOne({
        where: {
          ...(userId ? { user_id: userId } : {}),
          ticker,
          is_deleted: false,
        },
      }),
    ]);

    const quote = quotesMap.get(ticker) || null;
    const history = await marketDataService.getTickerHistory(ticker, timeframe, {
      forceRefresh,
      quote,
    });

    const watchlistItem = watchedRecord ? serializeWatchlistItem(watchedRecord, quote) : null;
    const priceStatus = watchlistItem
      ? watchlistItem.priceStatus
      : quote?.price !== null && quote?.price !== undefined
        ? 'no_target'
        : 'unavailable';

    sendSuccess({
      res,
      message: `Stock detail for ${ticker} retrieved successfully`,
      data: {
        ticker,
        exchange: watchedRecord?.exchange || quote?.exchange || 'IDX',
        name: quote?.name || watchedRecord?.custom_name || ticker,
        currency: quote?.currency || 'IDR',
        inWatchlist: Boolean(watchedRecord),
        priceStatus,
        quote,
        watchlistItem,
        history,
      },
      meta,
    });
  } catch (error: any) {
    sendError({ res, message: error.message || 'Failed to retrieve stock detail' });
  }
}

export async function getStockHistory(req: Request, res: Response): Promise<void> {
  try {
    const ticker = cleanTickerParam(req.params.ticker);
    if (!ticker) {
      sendError({ res, statusCode: 400, message: 'Stock ticker is required' });
      return;
    }

    const forceRefresh = req.query.refresh === 'true';
    const timeframe = parseTimeframe(req.query.timeframe);

    const history = await marketDataService.getTickerHistory(ticker, timeframe, { forceRefresh });

    sendSuccess({
      res,
      message: `Historical chart data for ${ticker} (${timeframe}) retrieved successfully`,
      data: history,
    });
  } catch (error: any) {
    sendError({ res, message: error.message || 'Failed to retrieve stock history' });
  }
}
