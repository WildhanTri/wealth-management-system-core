import { Model, DataTypes } from 'sequelize';
import { sequelize } from '../config/database.js';
import { baseModelAttributes, BaseAuditAttributes } from './BaseModel.js';

export interface WatchlistItemAttributes extends BaseAuditAttributes {
  user_id?: string | null;
  ticker: string;
  exchange: string;
  custom_name?: string | null;
  target_buy_price?: number | null;
  target_sell_price?: number | null;
  notes?: string | null;
  display_order?: number | null;
}

export class WatchlistItem
  extends Model<WatchlistItemAttributes>
  implements WatchlistItemAttributes
{
  declare id: string;
  declare user_id: string | null;
  declare ticker: string;
  declare exchange: string;
  declare custom_name: string | null;
  declare target_buy_price: number | null;
  declare target_sell_price: number | null;
  declare notes: string | null;
  declare display_order: number | null;

  declare created_at: Date;
  declare created_by: string | null;
  declare updated_at: Date;
  declare updated_by: string | null;
  declare is_active: boolean;
  declare is_deleted: boolean;
}

WatchlistItem.init(
  {
    ...baseModelAttributes,
    user_id: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'users',
        key: 'id',
      },
    },
    ticker: {
      type: DataTypes.STRING(24),
      allowNull: false,
    },
    exchange: {
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: 'IDX',
    },
    custom_name: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    target_buy_price: {
      type: DataTypes.DECIMAL(18, 2),
      allowNull: true,
      defaultValue: null,
      get() {
        const val = this.getDataValue('target_buy_price');
        return val !== null && val !== undefined ? parseFloat(val as any) : null;
      },
    },
    target_sell_price: {
      type: DataTypes.DECIMAL(18, 2),
      allowNull: true,
      defaultValue: null,
      get() {
        const val = this.getDataValue('target_sell_price');
        return val !== null && val !== undefined ? parseFloat(val as any) : null;
      },
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    display_order: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: 0,
    },
  },
  {
    sequelize,
    tableName: 'watchlist_items',
    modelName: 'WatchlistItem',
    indexes: [
      { fields: ['user_id'] },
      { fields: ['ticker'] },
      { fields: ['display_order'] },
      { fields: ['is_deleted'] },
    ],
  }
);
