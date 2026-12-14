import { z } from 'zod';

const tickerTransform = z
  .string()
  .trim()
  .min(1, 'Stock ticker is required')
  .max(24, 'Stock ticker is too long')
  .transform((val) => val.toUpperCase().replace(/^IDX:/, '').replace(/\.JK$/, '').trim())
  .refine((val) => /^[A-Z0-9.-]{1,16}$/.test(val), {
    message: 'Ticker must contain only letters, numbers, dots, or hyphens',
  });

export const createWatchlistItemSchema = z.object({
  ticker: tickerTransform,
  exchange: z.string().trim().min(1).max(16).default('IDX'),
  customName: z.string().trim().max(255).optional().nullable(),
  targetBuyPrice: z.number().min(0, 'Target buy price cannot be negative').optional().nullable(),
  targetSellPrice: z.number().min(0, 'Target sell price cannot be negative').optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  displayOrder: z.number().int().optional().nullable(),
});

export const updateWatchlistItemSchema = z.object({
  exchange: z.string().trim().min(1).max(16).optional(),
  customName: z.string().trim().max(255).optional().nullable(),
  targetBuyPrice: z.number().min(0, 'Target buy price cannot be negative').optional().nullable(),
  targetSellPrice: z.number().min(0, 'Target sell price cannot be negative').optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  displayOrder: z.number().int().optional().nullable(),
  isActive: z.boolean().optional(),
});

export const reorderWatchlistSchema = z.object({
  itemIds: z.array(z.string().min(1)).min(1, 'Item IDs array is required'),
});
