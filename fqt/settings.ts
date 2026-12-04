// npm run fqt:prepare / npm run fqt:restore: turns the FQT run-wide settings
// (fqt/README.md; FQT plan Sections 4.4 and 6.3) on ahead of time, e.g. before
// the FQT session, or puts the deployed defaults back and removes any test
// products the automated checks left behind. Each restarts only the services
// whose settings change.

import { removeTestProducts } from './lib/catalog.ts';
import { applyRunSettings, restoreDefaults, statementLogging } from './lib/settings.ts';

const action = process.argv[2];
if (action === 'apply') {
  console.log('Applying the FQT run-wide settings (Auth NODE_ENV=development, Gateway RATE_LIMIT_MAX=100000)...');
  applyRunSettings();
} else if (action === 'restore') {
  console.log('Restoring the deployed defaults...');
  statementLogging(false);
  restoreDefaults();
  const removed = removeTestProducts();
  if (removed > 0) console.log(`Removed ${removed} leftover test products.`);
} else {
  console.error('usage: node fqt/settings.ts apply|restore');
  process.exit(2);
}
console.log('Done.');
