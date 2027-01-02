import {spawnSync} from 'node:child_process';
import {readdirSync} from 'node:fs';

const page = process.argv.includes('--page');
const first = page
  ? ['live.cjs', 'live-eta.cjs', 'live-answer.cjs', 'live-clash.cjs', 'live-fuel.cjs',
     'live-sign.cjs', 'live-terminal.cjs', 'live-heading.cjs', 'live-flap.cjs', 'live-scope.cjs']
  : ['sessions.py', 'work.py', 'setup.py'];
const pattern = page ? /^live-.*\.cjs$/ : /^feature-.*\.py$/;
const files = readdirSync('test', {withFileTypes: true})
  .filter(f => f.isFile() && pattern.test(f.name)).map(f => f.name).sort();

// Keep the original order, then run new tests alphabetically.
for (const file of new Set([...first, ...files])) {
  const {error, status} = spawnSync(page ? process.execPath : 'python3', ['test/' + file], {stdio: 'inherit'});
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}
