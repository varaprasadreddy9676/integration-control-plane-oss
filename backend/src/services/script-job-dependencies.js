'use strict';

/**
 * Script jobs keep their npm packages on disk. After a move to a new server, a rebuilt container or a
 * lost volume those folders are missing, and the next scheduled run would fail. At startup we find the
 * active jobs whose packages are missing and install them in the background (the same install, check and
 * status recording as saving the job), so the next run finds them ready.
 */
async function prepareActiveJobDependencies(db, { trigger, isReady }) {
  const jobs = await db
    .collection('integration_configs')
    .find({ runtime: 'NODE_PROCESS', isActive: true, 'dependencies.0': { $exists: true } })
    .project({ script: 1, dependencies: 1, runtime: 1, orgId: 1, name: 1 })
    .toArray();

  let installing = 0;
  for (const job of jobs) {
    if (isReady(job)) continue;
    trigger(db, job);
    installing += 1;
  }
  return { checked: jobs.length, installing };
}

module.exports = { prepareActiveJobDependencies };
