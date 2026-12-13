// Emit a single transaction for psql or a verified direct Postgres connection.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = new URL('./', import.meta.url);
const migrations = new URL('../../supabase/migrations/', here);
const read = (path, base = here) => readFileSync(new URL(path, base), 'utf8');
export function schema() {
  const files = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
  return ['begin;', read('bootstrap.sql'), ...files.map(name => {
    const sql = read(name, migrations);
    
    return sql;
  }), read('runtime.sql'), 'commit;'].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(schema());
