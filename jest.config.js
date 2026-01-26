module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/**/*.test.ts'],
    setupFiles: ['<rootDir>/tests/setupEnv.ts'],
    setupFilesAfterEnv: ['<rootDir>/tests/setupDb.ts']
};
