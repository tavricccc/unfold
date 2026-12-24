// Runs every *.check.ts at once and shows what each printed. Run: bun tests/all.ts
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const files = readdirSync(import.meta.dir).filter((f) => f.endsWith('.check.ts'));
const codes = await Promise.all(files.map(async (f) => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, f)], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  console.log(`${code ? 'FAIL' : 'ok  '} ${f}: ${(out + err).trim()}`);
  return code;
}));
if (codes.some(Boolean)) process.exit(1);
