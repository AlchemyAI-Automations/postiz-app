// The platform API end to end: these tests talk to a real backend, orchestrator,
// Postgres, Redis and Temporal that are already running, and are the fake
// networks themselves. They need the container of `offload fork`.
module.exports = {
  ...require('./jest.config.js'),
  roots: ['<rootDir>/alchemyai/tests/e2e'],
  testMatch: ['**/*.e2e.ts'],
  testTimeout: 150000,
};
