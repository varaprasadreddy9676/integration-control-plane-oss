'use strict';

// Usage:
//   node src/scripts/restore-backup.js --list
//   node src/scripts/restore-backup.js --into scratch_db            (restore the newest set into another database)
//   node src/scripts/restore-backup.js --into <live db> --yes       (restore over the live database)
//
// Restores, in order: the newest baseline of the big logs, every log slice since then (oldest first),
// then the newest settings-and-state copy. Documents that already exist are left as they are.
// The folder comes from the Backups screen settings (or --path /folder).
// Restoring into the live database needs --yes and should be done with the gateway stopped.

const mongodb = require('../mongodb');
const settingsStore = require('../services/backups/settings');
const { createDestination } = require('../services/backups/destinations');
const { restoreArchive } = require('../services/backups/archive');

function readArgs(argv) {
  const args = { list: false, into: null, yes: false, path: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--list') args.list = true;
    else if (argv[i] === '--into') args.into = argv[++i];
    else if (argv[i] === '--yes') args.yes = true;
    else if (argv[i] === '--path') args.path = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!args.list && !args.into) throw new Error('Give --list or --into <database>');
  return args;
}

/** The files to restore, in order: newest baseline, slices from after it (oldest first), newest state. */
function restorePlan(files) {
  const newest = (kind) => files.filter((f) => f.name.startsWith(`${kind}-`)).sort((a, b) => (a.name < b.name ? 1 : -1));
  const baseline = newest('baseline')[0];
  const slices = newest('slice').sort((a, b) => (a.name > b.name ? 1 : -1));
  const state = newest('state')[0];
  return [baseline, ...slices, state].filter(Boolean);
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  await mongodb.connect();
  const db = mongodb.getDb();
  const settings = await settingsStore.load(db);
  const destination = createDestination(args.path ? { type: 'local', path: args.path } : settings.destination);
  const plan = restorePlan(await destination.list());
  if (args.list) {
    for (const file of plan) console.log(`${file.name}  ${(file.bytes / 1e6).toFixed(1)} MB`);
    if (!plan.length) console.log('No backups found in', destination.describe());
    return;
  }
  const live = args.into === db.databaseName;
  if (live && !args.yes) throw new Error(`${args.into} is the live database. Add --yes to restore over it (stop the gateway first).`);
  if (!plan.length) throw new Error(`No backups found in ${destination.describe()}`);
  const target = db.client.db(args.into);
  for (const file of plan) {
    const read = await restoreArchive(destination.get(file.name), target);
    console.log(`${file.name}: ${Object.entries(read).map(([c, n]) => `${c} ${n}`).join(', ')}`);
  }
  console.log(`Restored into ${args.into}`);
}

if (require.main === module) {
  main().then(() => mongodb.close()).catch((error) => { console.error(error.message); process.exit(1); });
}

module.exports = { restorePlan, readArgs };
