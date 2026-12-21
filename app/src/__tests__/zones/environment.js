/**
 * A Jest environment that runs a suite in a chosen time zone.
 *
 * Day-boundary bugs are invisible on a machine set to UTC, which is where CI
 * runs. TZ has to be set on the real process: the `process.env` a test sees is
 * Jest's copy, and assigning TZ there changes nothing. An environment runs in
 * the worker itself, so it can set the zone for its suite and put the
 * worker's own back afterwards for whatever suite runs next.
 *
 * Use with a docblock:
 *   @jest-environment ./src/__tests__/zones/environment.js
 *   @jest-environment-options {"timezone": "Asia/Dubai"}
 */

const { TestEnvironment } = require('jest-environment-node');

class ZonedEnvironment extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    this.timezone = config.projectConfig.testEnvironmentOptions.timezone;
    this.previous = process.env.TZ;
  }

  async setup() {
    if (this.timezone) process.env.TZ = this.timezone;
    await super.setup();
  }

  async teardown() {
    if (this.previous === undefined) delete process.env.TZ;
    else process.env.TZ = this.previous;
    await super.teardown();
  }
}

module.exports = ZonedEnvironment;
