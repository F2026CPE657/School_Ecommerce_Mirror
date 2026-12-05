// npm run fqt:prepare / npm run fqt:restore: turns the FQT run-wide settings
// (fqt/README.md; FQT plan Sections 4.4 and 6.3) on ahead of time, e.g. before
// the FQT session, or puts the deployed defaults back and removes any test
// products the automated checks left behind. Each restarts only the services
// whose settings change.

import { cleanUpAfterStoppedRun } from './lib/cleanup.ts';
import { applyRunSettings, restoreDefaults } from './lib/settings.ts';

// Both also put back anything a stopped run of the automated checks left
// behind (lib/cleanup.ts), so the store works normally afterwards.
const action = process.argv[2];
if (action === 'apply') {
  console.log('Applying the FQT run-wide settings (Auth NODE_ENV=development, Gateway RATE_LIMIT_MAX=100000)...');
  for (const fix of cleanUpAfterStoppedRun()) console.log(`  ${fix}`);
  applyRunSettings();
} else if (action === 'restore') {
  console.log('Restoring the deployed defaults...');
  for (const fix of cleanUpAfterStoppedRun()) console.log(`  ${fix}`);
  restoreDefaults();
} else {
  console.error('usage: node fqt/settings.ts apply|restore');
  process.exit(2);
}
console.log('Done.');
