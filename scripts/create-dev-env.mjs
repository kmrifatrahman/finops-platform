// Creates .env from .env.example with fresh random secrets (local dev and CI only).
// Every CHANGE_ME gets its own value; passwords inside URLs match their *_PASSWORD keys.
// Never overwrites an existing .env. Prints key names only, never values.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const target = process.argv[2] ?? '.env';
if (existsSync(target)) {
  console.error(`${target} already exists; not overwriting.`);
  process.exit(1);
}

const secret = () => randomBytes(24).toString('base64url');
const values = {
  POSTGRES_PASSWORD: secret(),
  POSTGRES_APP_PASSWORD: secret(),
  POSTGRES_WORKER_PASSWORD: secret(),
  REDIS_PASSWORD: secret(),
};
const urlPasswords = {
  DATABASE_URL: 'POSTGRES_PASSWORD',
  DATABASE_APP_URL: 'POSTGRES_APP_PASSWORD',
  DATABASE_WORKER_URL: 'POSTGRES_WORKER_PASSWORD',
  REDIS_URL: 'REDIS_PASSWORD',
};

const generated = [];
const lines = readFileSync('.env.example', 'utf8')
  .split('\n')
  .map((line) => {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (!match?.[2].includes('CHANGE_ME')) return line;
    const [, key, value] = match;
    const fill = urlPasswords[key] ? values[urlPasswords[key]] : (values[key] ?? secret());
    generated.push(key);
    return `${key}=${value.replace('CHANGE_ME', fill)}`;
  });
writeFileSync(target, lines.join('\n'), { mode: 0o600 });
console.log(`Wrote ${target} with generated values for: ${generated.join(', ')}`);
