/**
 * @jest-environment ./src/__tests__/zones/environment.js
 * @jest-environment-options {"timezone": "America/New_York"}
 */

import { localDaySuite } from './days';

// 20:30 on Saturday 19 December: 01:30 on the 20th in UTC.
localDaySuite('America/New_York', () => new Date(2026, 11, 19, 20, 30));
