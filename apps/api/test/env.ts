// Harus di-import paling awal oleh setiap spec.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://resto:resto_dev@localhost:5432/resto_etha_test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.SEED_DEMO = 'true';
process.env.LOGIN_MAX_FAILURES = '5';
process.env.LOGIN_RATE_PER_MIN = '10000';
