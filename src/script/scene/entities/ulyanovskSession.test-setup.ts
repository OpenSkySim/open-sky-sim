/**
 * Imported first by a test that runs on the Ulyanovsk: state/activeCarrier.ts
 * reads the carrier once, when it loads, from a worker-style name (node's
 * test runner gives each test file its own process).
 */
(globalThis as { name?: string }).name = 'carrier=ulyanovsk';
