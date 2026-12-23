/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  testTimeout: 30000,
  projects: [
    {
      displayName: 'unit',
      testEnvironment: 'node',
      rootDir: __dirname,
      testMatch: ['**/tests/unit/**/*.test.ts'],
      transform: {
        '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
      },
      moduleNameMapper: {
        '^@hookrelay/core$': '<rootDir>/packages/core/src/index.ts',
        '^@hookrelay/db$': '<rootDir>/packages/db/src/index.ts',
      },
      clearMocks: true,
    },
    {
      displayName: 'contract',
      testEnvironment: 'node',
      rootDir: __dirname,
      testMatch: ['**/tests/contract/**/*.test.ts'],
      transform: {
        '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
      },
      moduleNameMapper: {
        '^@hookrelay/core$': '<rootDir>/packages/core/src/index.ts',
        '^@hookrelay/db$': '<rootDir>/packages/db/src/index.ts',
      },
      clearMocks: true,
    },
    {
      displayName: 'integration',
      testEnvironment: 'node',
      rootDir: __dirname,
      testMatch: ['**/tests/integration/**/*.test.ts'],
      transform: {
        '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
      },
      moduleNameMapper: {
        '^@hookrelay/core$': '<rootDir>/packages/core/src/index.ts',
        '^@hookrelay/db$': '<rootDir>/packages/db/src/index.ts',
      },
      clearMocks: true,
    },
  ],
};
