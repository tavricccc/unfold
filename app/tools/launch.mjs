import electron from 'electron';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const smoke = process.argv.includes('--smoke');
const temp = smoke ? mkdtempSync(join(tmpdir(), 'unfold-desktop-')) : undefined;
if (temp) env.UNFOLD_DATA_DIR = temp;
try {
  const result = spawnSync(electron, [process.argv.includes('--asar') ? 'artifacts/win-unpacked/resources/app.asar' : '.', ...(smoke ? ['--unfold-smoke'] : []), ...(process.argv.includes('--contest') ? ['--contest'] : [])], {
    env, stdio: 'inherit', windowsHide: true, timeout: smoke ? 60000 : undefined,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
