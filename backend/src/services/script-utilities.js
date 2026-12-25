'use strict';

function datetime(date, time, timezone) {
  if (!date) return null;
  const clock = time || '00:00:00';
  const zone = timezone || '+05:30'; // documented legacy default; callers may pass an org/integration IANA zone
  if (/^(?:[+-]\d{2}:\d{2}|Z)$/i.test(zone)) {
    const offset = zone.toUpperCase() === 'Z' ? '+00:00' : zone;
    const instant = new Date(`${date}T${clock}${offset}`);
    return Number.isNaN(instant.getTime()) ? null : Math.floor(instant.getTime() / 1000);
  }

  const dateMatch = String(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = String(clock).match(/^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
  if (!dateMatch || !timeMatch) return null;
  const parts = [...dateMatch.slice(1), timeMatch[1], timeMatch[2], timeMatch[3] || '00'];
  const [year, month, day, hour, minute, second] = parts.map(Number);
  const millisecond = Number((timeMatch[4] || '').padEnd(3, '0'));
  const wallTime = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  const normalized = new Date(wallTime);
  if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() + 1 !== month || normalized.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const fieldsAt = (instant) => {
    const result = {};
    for (const item of formatter.formatToParts(new Date(instant))) {
      if (item.type !== 'literal') result[item.type] = Number(item.value);
    }
    return result;
  };
  const localEpochAt = (instant) => {
    const p = fieldsAt(instant);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  };
  const offsets = new Set();
  for (let hours = -36; hours <= 36; hours += 3) {
    const instant = wallTime + hours * 60 * 60 * 1000;
    offsets.add(localEpochAt(instant) - Math.floor(instant / 1000) * 1000);
  }
  const matches = [];
  const forwardMatches = [];
  for (const offset of offsets) {
    const instant = wallTime - offset;
    const actual = fieldsAt(instant);
    const actualWall = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
    if (actualWall === wallTime - millisecond) matches.push(instant);
    else if (actualWall > wallTime - millisecond) forwardMatches.push({ instant, actualWall });
  }
  // On an ambiguous fall-back wall time choose the earlier instant. For a
  // spring-forward gap, compatible disambiguation moves forward by the gap.
  let result;
  if (matches.length) result = Math.min(...matches);
  else if (forwardMatches.length) {
    forwardMatches.sort((a, b) => a.actualWall - b.actualWall || a.instant - b.instant);
    result = forwardMatches[0].instant;
  } else return null;
  return Math.floor(result / 1000);
}

/**
 * The utility functions every transformation script sees (epoch, datetime,
 * uppercase, lowercase, trim, formatPhone, get). Pure, with no dependencies, so
 * the stage runtime's child process can offer the very same functions to
 * scripts migrated from transformations and follow-ups.
 */

/**
 * Global utility functions available to all transformation scripts
 */
function getGlobalUtilities() {
  // Define epoch as a standalone function so datetime can reference it directly
  const epochFn = (dateStr) => {
    if (!dateStr) return null;
    try {
      let date;
      if (typeof dateStr === 'number') {
        date = dateStr > 10000000000 ? new Date(dateStr) : new Date(dateStr * 1000);
      } else if (dateStr.includes('/')) {
        // Handle DD/MM/YYYY or DD/MM/YYYY HH:MM AM/PM format
        const parts = dateStr.split(' ');
        const [day, month, year] = parts[0].split('/');

        if (parts.length > 1) {
          // Has time component like "04/02/2026 04:07 PM"
          const timeStr = parts.slice(1).join(' ');
          const isoDateStr = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')} ${timeStr}`;
          date = new Date(isoDateStr);
        } else {
          // Date only like "04/02/2026"
          date = new Date(year, month - 1, day);
        }
      } else if (dateStr.match(/^\d{1,2}-[A-Za-z]{3}-\d{4}/)) {
        const parts = dateStr.split(/[\s-]+/);
        const monthMap = {
          jan: 0,
          feb: 1,
          mar: 2,
          apr: 3,
          may: 4,
          jun: 5,
          jul: 6,
          aug: 7,
          sep: 8,
          oct: 9,
          nov: 10,
          dec: 11,
        };
        date = new Date(parts[2], monthMap[parts[1].toLowerCase().substring(0, 3)], parts[0]);
      } else {
        date = new Date(dateStr);
      }
      return Number.isNaN(date.getTime()) ? null : Math.floor(date.getTime() / 1000);
    } catch (_e) {
      return null;
    }
  };

  return {
    // Date/Time utilities
    epoch: epochFn,

    datetime,

    // String utilities
    uppercase: (str) => (str ? String(str).toUpperCase() : str),

    lowercase: (str) => (str ? String(str).toLowerCase() : str),

    trim: (str) => (str ? String(str).trim() : str),

    // Phone utilities
    formatPhone: (phone, countryCode) => {
      if (!phone) return phone;
      const cc = countryCode || '91';
      const cleaned = String(phone).replace(/\D/g, '');
      if (cleaned.startsWith(cc)) return `+${cleaned}`;
      return `+${cc}${cleaned}`;
    },

    // Object utilities
    get: (obj, path, defaultValue) => {
      if (!path || !obj) return defaultValue;
      const keys = path.split('.');
      let value = obj;
      for (const key of keys) {
        value = value?.[key];
        if (value === undefined) return defaultValue;
      }
      return value;
    },
  };
}

module.exports = { getGlobalUtilities, datetime };
