import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { problems } from '../sidecar/check.ts';
import { compiled, compileJsx, jsxProblems, PARTS } from '../sidecar/jsx.ts';
import { RESPONSE_SCHEMA, SYSTEM_PROMPT } from '../sidecar/prompt.ts';

let bad = 0;
const assert = (cond: boolean, msg: string, got?: unknown) => { if (!cond) { bad++; console.log('FAIL:', msg, got ?? ''); } };
const says = (jsx: string, part: string) => assert(jsxProblems(jsx).some((p) => p.includes(part)), `says "${part}"`, jsxProblems(jsx));

for (const f of readdirSync(join(import.meta.dir, 'visuals'))) {
  const found = jsxProblems(readFileSync(join(import.meta.dir, 'visuals', f), 'utf8'));
  assert(!found.length, `${f} is fine`, found);
}
// what Claude is told matches what there is
const example = /Example \(three steps; the shape[^\n]*\n`([\s\S]*?)`\n/.exec(SYSTEM_PROMPT)?.[1] ?? '';
assert(!!example && !jsxProblems(example).length, 'the example in the prompt compiles', jsxProblems(example));
const frame = readFileSync(join(import.meta.dir, '..', 'src/kit/parts.js'), 'utf8');
const given = frame.slice(frame.indexOf('Object.assign(Object.create(null)'), frame.indexOf('U.play = (make)'));
for (const name of PARTS) {
  assert(new RegExp(`\\b${name}\\b`).test(given), `the frame gives ${name}`);
  assert(name === 'Fragment' || new RegExp(`<${name}\\b`).test(SYSTEM_PROMPT), `the prompt explains ${name}`);
}
assert(!(RESPONSE_SCHEMA.properties.steps.items.properties.scene.properties.kind.enum as readonly string[]).includes('html'), 'new visuals are jsx, not html');

says('', 'empty');
says('function App() { return <div><p></div>; }', 'does not parse');
says('function App() { return <div><p></div>; }', 'line 1');
says("import { x } from 'y';\nfunction App() { return <Scene />; }", 'imports a module');
says('function Picture() { return <Scene />; }', 'named App');
says('function App() { return <Scene><Slidder /></Scene>; }', '<Slidder> is not a part');
says('function App() { return <Scene><Icon name="no-such-icon" x={1} y={1} /></Scene>; }', 'unknown icon');
says('function App() { return <image href="https://example.com/a.png" />; }', 'external URL');
assert(!jsxProblems('const Ball = ({ x }) => <circle cx={x} r={4} />;\nconst App = () => <Scene>{1 < 2 && <Ball x={3} />}</Scene>;').length, 'a visual may define its own parts');
assert(!jsxProblems('export default function App() { return <><Scene /></>; }').length, 'export is dropped');
const js = compileJsx('export default function App() { return <Label x={1}>中文 $&</Label>; }');
assert('js' in js && js.js.includes('中文 $&') && !/\bexport\b/.test(js.js), 'compiles to plain code', js);
assert(!!compiled({ kind: 'jsx', jsx: 'function App() { return <Scene />; }' }).js, 'a visual gets its code');
assert(problems({ kind: 'jsx', jsx: 'function App( {' }, []).length === 1, 'the lesson check covers jsx');

console.log(bad ? `${bad} failed` : 'jsx checks ok');
if (bad) process.exit(1);
