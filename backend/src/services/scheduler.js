const { VM, insideScript } = require('../utils/secure-vm');
const { log, logError } = require('../logger');
const { getGlobalUtilities, datetime } = require('./script-utilities');

/**
 * Utility functions available in scheduling scripts: the shared ones every script sees (epoch,
 * datetime), plus the date arithmetic scheduling needs. Runs inside the sandbox (insideScript).
 */
function schedulingUtilities(defaultTimezone) {
  const shared = getGlobalUtilities();
  return {
    // Date/Time conversion utilities
    epoch: shared.epoch,
    datetime: (date, time, timezone) => shared.datetime(date, time, timezone || defaultTimezone),

    // Date parsing
    parseDate: (dateString) => {
      const parsed = new Date(dateString);
      if (Number.isNaN(parsed.getTime())) {
        throw new Error(`Invalid date string: ${dateString}`);
      }
      return parsed;
    },

    // Time manipulation (hours)
    addHours: (date, hours) => {
      return new Date(new Date(date).getTime() + Number(hours) * 60 * 60 * 1000);
    },
    subtractHours: (date, hours) => {
      return new Date(new Date(date).getTime() - Number(hours) * 60 * 60 * 1000);
    },

    // Time manipulation (days)
    addDays: (date, days) => {
      const result = new Date(date);
      result.setUTCDate(result.getUTCDate() + days);
      return result;
    },
    subtractDays: (date, days) => {
      const result = new Date(date);
      result.setUTCDate(result.getUTCDate() - days);
      return result;
    },

    // Time manipulation (minutes)
    addMinutes: (date, minutes) => {
      return new Date(new Date(date).getTime() + Number(minutes) * 60 * 1000);
    },
    subtractMinutes: (date, minutes) => {
      return new Date(new Date(date).getTime() - Number(minutes) * 60 * 1000);
    },

    // Get current time
    now: () => new Date(),

    // Convert to Unix timestamp (ms)
    toTimestamp: (date) => {
      if (date instanceof Date) {
        return date.getTime();
      }
      return new Date(date).getTime();
    },
  };
}

/**
 * Execute scheduling script in sandboxed environment
 * @param {string} script - JavaScript scheduling script
 * @param {Object} event - Event payload
 * @param {Object} context - Additional context (eventType, orgId, __KEEP_integrationConfig__)
 * @returns {Promise<number|Object>} Unix timestamp (ms) for DELAYED, or config object for RECURRING
 */
async function executeSchedulingScript(script, event, context = {}) {
  try {
    const defaultTimezone = context.timezone || context.orgTimezone || context.__KEEP_integrationConfig__?.timezone || context.__KEEP_integrationConfig__?.defaultTimezone || '+05:30';

    // Create sandboxed VM
    const vm = new VM({
      timeout: 5000, // 5 second timeout
      allowAsync: false, // Scheduling scripts are synchronous
      sandbox: {
        event, // Event payload
        context, // Additional context
        // Logging (limited)
        console: {
          log: (...args) => log('debug', 'Scheduling script log', { message: args.join(' ') }),
          error: (...args) => log('warn', 'Scheduling script error', { message: args.join(' ') }),
        },
      },
      library: [insideScript(schedulingUtilities, { uses: [datetime, getGlobalUtilities], args: [defaultTimezone] })],
    });

    // Wrap script in a function to allow return statements
    // Return the result so SecureVM captures it correctly
    const wrappedScript = `return (function() { ${script} })()`;

    // Execute the script (SecureVM returns a Promise)
    const result = await vm.run(wrappedScript);

    // Validate result
    if (typeof result === 'number') {
      const now = Date.now();
      const minTimestamp = Math.max(Date.UTC(2000, 0, 1), now - 5 * 365 * 24 * 60 * 60 * 1000);
      const maxTimestamp = now + 5 * 365 * 24 * 60 * 60 * 1000;
      if (!Number.isFinite(result) || result < minTimestamp || result > maxTimestamp) {
        throw new Error('Scheduled time must be a finite timestamp within the past five years and no more than five years ahead (year 2000 minimum)');
      }
      return result;
    } else if (typeof result === 'object' && result !== null) {
      // RECURRING mode: validate config object
      validateRecurringConfig(result);
      return result;
    } else {
      throw new Error('Script must return a number (timestamp) or object (recurring config)');
    }
  } catch (err) {
    logError(err, {
      scope: 'executeSchedulingScript',
      eventType: context.eventType,
    });
    throw new Error(`Scheduling script execution failed: ${err.message}`);
  }
}

/**
 * Validate recurring integration configuration
 * @param {Object} config - Recurring config from script
 */
function validateRecurringConfig(config) {
  if (!config.firstOccurrence || typeof config.firstOccurrence !== 'number') {
    throw new Error('Recurring config must have firstOccurrence (Unix timestamp)');
  }

  // Allow a small grace period for recurring first occurrence (same as DELAYED mode)
  // This prevents the recurring validation from being stricter than the worker's past-time check
  const gracePeriodMs = 60000; // 1 minute
  if (config.firstOccurrence < Date.now() - gracePeriodMs) {
    throw new Error('First occurrence must not be more than 1 minute in the past');
  }

  if (!config.intervalMs || typeof config.intervalMs !== 'number' || config.intervalMs < 60000) {
    throw new Error('intervalMs must be at least 60000 (1 minute)');
  }

  // Validate end condition (one of: maxOccurrences, endDate)
  if (config.maxOccurrences) {
    if (typeof config.maxOccurrences !== 'number' || config.maxOccurrences < 2 || config.maxOccurrences > 365) {
      throw new Error('maxOccurrences must be between 2 and 365');
    }
  } else if (config.endDate) {
    if (typeof config.endDate !== 'number' || config.endDate <= config.firstOccurrence) {
      throw new Error('endDate must be after firstOccurrence');
    }
  } else {
    throw new Error('Recurring config must have either maxOccurrences or endDate');
  }
}

/**
 * Calculate next occurrence for recurring integration
 * @param {Object} recurringConfig - Recurring configuration
 * @param {number} currentOccurrence - Current occurrence number (1 = first, 2 = second, etc.)
 * @returns {number|null} Next occurrence timestamp or null if series is complete
 */
function calculateNextOccurrence(recurringConfig, currentOccurrence) {
  const { firstOccurrence, intervalMs, maxOccurrences, endDate } = recurringConfig;

  // currentOccurrence is 1-based (1 = first occurrence, 2 = second, etc.)
  const nextTimestamp = firstOccurrence + intervalMs * (currentOccurrence - 1);

  // Check if series is complete
  if (maxOccurrences && currentOccurrence > maxOccurrences) {
    return null; // Series complete
  }

  if (endDate && nextTimestamp > endDate) {
    return null; // Past end date
  }

  return nextTimestamp;
}

module.exports = {
  executeSchedulingScript,
  calculateNextOccurrence,
  validateRecurringConfig,
};
