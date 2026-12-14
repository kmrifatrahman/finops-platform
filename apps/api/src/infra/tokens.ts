/** Injection tokens for infrastructure clients shared across API modules. */
export const API_ENV = Symbol('API_ENV');
export const PG_POOL = Symbol('PG_POOL');
export const CLICKHOUSE = Symbol('CLICKHOUSE');
export const REDIS = Symbol('REDIS');
export const RATE_LIMIT_STORAGE = Symbol('RATE_LIMIT_STORAGE');
export const HEALTH_CHECKS = Symbol('HEALTH_CHECKS');
export const DB = Symbol('DB');
export const ACCESS_TOKEN_VERIFIER = Symbol('ACCESS_TOKEN_VERIFIER');
