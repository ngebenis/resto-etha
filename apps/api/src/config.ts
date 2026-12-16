import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Muat .env (root repo atau cwd) bila ada; variabel yang sudah diset di proses tidak ditimpa.
for (const p of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env'), resolve(process.cwd(), 'deploy/.env')]) {
  if (existsSync(p)) {
    try {
      process.loadEnvFile(p);
    } catch {
      /* abaikan */
    }
    break;
  }
}

export interface AppConfig {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  accessTtlSec: number;
  refreshTtlSec: number;
  corsOrigins: string[];
  timezone: string;
  seedDemo: boolean;
  seedOwnerPassword?: string;
  loginMaxFailures: number;
  loginLockSec: number;
  loginRatePerMin: number;
  swaggerEnabled: boolean;
  /** Jumlah hop reverse proxy tepercaya (agar req.ip dan rate limit memakai IP klien asli). 0 = tidak ada. */
  trustProxy: number;
  printWorker: boolean;
  printTimeoutMs: number;
  printMaxAttempts: number;
}

const DEV_SECRET = 'dev-only-secret-change-me';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const cfg: AppConfig = {
    nodeEnv,
    port: Number(env.API_PORT ?? 3000),
    databaseUrl: env.DATABASE_URL ?? 'postgresql://resto:resto_dev@localhost:5432/resto_etha',
    jwtAccessSecret: env.JWT_ACCESS_SECRET ?? DEV_SECRET,
    jwtRefreshSecret: env.JWT_REFRESH_SECRET ?? DEV_SECRET + '-refresh',
    accessTtlSec: Number(env.ACCESS_TTL_SEC ?? 12 * 3600),
    refreshTtlSec: Number(env.REFRESH_TTL_SEC ?? 14 * 24 * 3600),
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:5174,http://localhost:5175').split(',').map((s) => s.trim()).filter(Boolean),
    timezone: env.APP_TIMEZONE ?? 'Asia/Jakarta',
    seedDemo: (env.SEED_DEMO ?? (nodeEnv === 'production' ? 'false' : 'true')) === 'true',
    seedOwnerPassword: env.SEED_OWNER_PASSWORD,
    loginMaxFailures: Number(env.LOGIN_MAX_FAILURES ?? 5),
    loginLockSec: Number(env.LOGIN_LOCK_SEC ?? 300),
    loginRatePerMin: Number(env.LOGIN_RATE_PER_MIN ?? 20),
    trustProxy: Number(env.TRUST_PROXY ?? 0),
    swaggerEnabled: (env.SWAGGER_ENABLED ?? (nodeEnv === 'production' ? 'false' : 'true')) === 'true',
    printWorker: (env.PRINT_WORKER ?? (nodeEnv === 'test' ? 'false' : 'true')) === 'true',
    printTimeoutMs: Number(env.PRINT_TIMEOUT_MS ?? 5000),
    printMaxAttempts: Number(env.PRINT_MAX_ATTEMPTS ?? 5),
  };
  if (nodeEnv === 'production') {
    if (cfg.jwtAccessSecret.startsWith(DEV_SECRET) || cfg.jwtRefreshSecret.startsWith(DEV_SECRET)) {
      throw new Error('JWT_ACCESS_SECRET dan JWT_REFRESH_SECRET wajib diset pada production');
    }
    if (cfg.jwtAccessSecret.length < 32 || cfg.jwtRefreshSecret.length < 32) throw new Error('JWT secret minimal 32 karakter pada production');
    if (cfg.jwtAccessSecret === cfg.jwtRefreshSecret) throw new Error('JWT_ACCESS_SECRET dan JWT_REFRESH_SECRET harus berbeda');
    if (cfg.corsOrigins.includes('*')) throw new Error('CORS_ORIGINS tidak boleh * pada production');
  }
  return cfg;
}
