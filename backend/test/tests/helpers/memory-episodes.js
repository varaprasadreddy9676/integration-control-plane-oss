'use strict';

/** In-memory stand-in for src/data/alert-episodes.js; share one between watchers to act as two processes. */
function createMemoryEpisodes() {
  const docs = new Map();
  return {
    openEpisode: async (kind, ref, fields = {}) => {
      const id = `${kind}:${ref}`;
      if (docs.has(id)) return false;
      docs.set(id, { ...fields, kind, ref: String(ref) });
      return true;
    },
    closeEpisode: async (kind, ref) => docs.delete(`${kind}:${ref}`),
    listEpisodes: async (kind) => [...docs.values()].filter((doc) => doc.kind === kind),
  };
}

module.exports = { createMemoryEpisodes };
