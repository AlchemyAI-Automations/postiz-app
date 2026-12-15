// Pruebas de las modificaciones propias del fork (ver ALCHEMYAI.md).
// Upstream quitó sus pruebas y su jest.config.ts raíz depende de @nx/jest, que
// ya no está instalado; estas corren aparte:
//   pnpm exec jest -c alchemyai/jest.config.js
module.exports = {
  rootDir: '..',
  testEnvironment: 'node',
  roots: ['<rootDir>/alchemyai/tests'],
  testMatch: ['**/*.spec.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      { tsconfig: '<rootDir>/alchemyai/tests/tsconfig.json' },
    ],
  },
  moduleNameMapper: {
    '^@gitroom/backend/(.*)$': '<rootDir>/apps/backend/src/$1',
    '^@gitroom/helpers/(.*)$': '<rootDir>/libraries/helpers/src/$1',
    '^@gitroom/nestjs-libraries/(.*)$':
      '<rootDir>/libraries/nestjs-libraries/src/$1',
    '^@gitroom/orchestrator/(.*)$': '<rootDir>/apps/orchestrator/src/$1',
  },
};
