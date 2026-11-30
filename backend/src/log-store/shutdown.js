'use strict';

async function stopLogStoreBeforeMongo(logsStore, mongodb) {
  if (logsStore && typeof logsStore.shutdown === 'function') {
    await logsStore.shutdown().catch(() => {});
  }
  if (mongodb && typeof mongodb.close === 'function') {
    await mongodb.close().catch(() => {});
  }
}

module.exports = { stopLogStoreBeforeMongo };
