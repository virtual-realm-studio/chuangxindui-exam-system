'use strict';

const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'tests/e2e',
  // Electron 实例共享系统托盘与单实例锁，用例必须串行执行
  fullyParallel: false,
  workers: 1,
  timeout: 90 * 1000,
  expect: { timeout: 10 * 1000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }]
  ],
  outputDir: 'test-results'
});
