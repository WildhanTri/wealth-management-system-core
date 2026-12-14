import { Router } from 'express';
import {
  listWatchlist,
  listMarketCatalog,
  getStockDetail,
  getStockHistory,
  createWatchlistItem,
  updateWatchlistItem,
  reorderWatchlistItems,
  deleteWatchlistItem,
} from '../controllers/watchlist.controller.js';
import { validate } from '../middlewares/validator.js';
import {
  createWatchlistItemSchema,
  updateWatchlistItemSchema,
  reorderWatchlistSchema,
} from '../validations/watchlist.schema.js';

const router = Router();

router.get('/', listWatchlist);
router.get('/catalog', listMarketCatalog);
router.get('/stocks/:ticker/history', getStockHistory);
router.get('/stocks/:ticker', getStockDetail);
router.put('/reorder', validate(reorderWatchlistSchema), reorderWatchlistItems);
router.post('/', validate(createWatchlistItemSchema), createWatchlistItem);
router.put('/:id', validate(updateWatchlistItemSchema), updateWatchlistItem);
router.delete('/:id', deleteWatchlistItem);

export default router;
