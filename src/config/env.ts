import dotenv from 'dotenv';
import path from 'path';

// Load .env file
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';

export const env = {
  port: parseInt(process.env.PORT || '5000', 10),
  nodeEnv,
  isProduction,
  corsOrigin: process.env.CORS_ORIGIN || '*',
  database: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'Root@123',
    name: process.env.DB_NAME || 'crescent_wealth_db',
    logging: process.env.DB_LOGGING === 'true',
    ssl: process.env.DB_SSL === 'true',
    sslRejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true',
    skipEnsure:
      process.env.DB_SKIP_ENSURE !== undefined
        ? process.env.DB_SKIP_ENSURE === 'true'
        : isProduction,
    syncAlter:
      process.env.DB_SYNC_ALTER !== undefined
        ? process.env.DB_SYNC_ALTER === 'true'
        : !isProduction,
  },
  jwt: {
    secret: process.env.JWT_SECRET || 'crescent_wealth_jwt_super_secret_key_2026_x9281',
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },
  aes: {
    secretKey: process.env.AES_SECRET_KEY || 'CrescentWealthSecureKey20261107_',
    iv: process.env.AES_IV || 'CrescentIv16Byte',
  },
  marketData: {
    provider: (process.env.MARKET_DATA_PROVIDER || 'google_sheets').trim().toLowerCase(),
    cacheTtlSeconds: Math.max(
      30,
      parseInt(process.env.MARKET_DATA_CACHE_TTL_SECONDS || '600', 10) || 600
    ),
    googleSheets: {
      credentialsPath: (
        process.env.GOOGLE_SPREADHSHEET_CREDENTIALS ||
        process.env.GOOGLE_SPREADSHEET_CREDENTIALS ||
        ''
      ).trim(),
    },
  },
};

