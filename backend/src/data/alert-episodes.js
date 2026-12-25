'use strict';

/**
 * Problems that have been alerted and are not over yet, one document each.
 * The unique _id makes one process the one that sends the alert, and one the
 * all-clear, however many are running and however often they restart.
 */

const COLLECTION = 'alert_episodes';

const collection = async () => (await require('../mongodb').getDbSafe()).collection(COLLECTION);
const idOf = (kind, ref) => `${kind}:${ref}`;

/** True for the one caller that opened the episode, who then sends the alert. */
async function openEpisode(kind, ref, fields = {}) {
  try {
    await (await collection()).insertOne({ ...fields, _id: idOf(kind, ref), kind, ref: String(ref), openedAt: new Date() });
    return true;
  } catch (error) {
    if (error?.code === 11000) return false;
    throw error;
  }
}

/** True for the one caller that closed the episode, who then sends the all-clear. */
async function closeEpisode(kind, ref) {
  const result = await (await collection()).deleteOne({ _id: idOf(kind, ref) });
  return result.deletedCount === 1;
}

async function listEpisodes(kind) {
  return (await collection()).find({ kind }).toArray();
}

module.exports = { COLLECTION, openEpisode, closeEpisode, listEpisodes };
