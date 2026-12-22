/**
 * @jest-environment ./src/__tests__/zones/environment.js
 * @jest-environment-options {"timezone": "Asia/Dubai"}
 */

import { localDaySuite } from './days';

// 02:00 on Saturday 19 December: 22:00 on the 18th in UTC.
localDaySuite('Asia/Dubai', () => new Date(2026, 11, 19, 2, 0));
