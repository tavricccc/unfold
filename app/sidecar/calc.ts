// The calculator Claude can call: exact arithmetic instead of mental maths.
import { compile, type Scope } from '../src/widgets/expr.ts';

/** A value as Claude reads it back: up to 12 significant digits, no float noise. */
export function show(v: number): string {
  if (Number.isNaN(v)) return 'NaN (undefined, e.g. sqrt of a negative or 0/0)';
  if (!Number.isFinite(v)) return v > 0 ? 'Infinity' : '-Infinity';
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
  const s = Number(v.toPrecision(12)).toString();
  return s.includes('e') ? v.toPrecision(12).replace(/\.?0+e/, 'e') : s;
}

/**
 * Evaluates each line in order: "name = expression" stores a value for the lines after it, any
 * other line is just evaluated. Returns one result line per input line.
 */
export function calculate(lines: string[]): string[] {
  const scope: Scope = { deg: Math.PI / 180 };
  return lines.map((raw) => {
    const line = raw.trim();
    if (!line) return '';
    const m = /^([a-zA-Z_][a-zA-Z_0-9]*)\s*=(?!=)\s*(.+)$/.exec(line);
    try {
      if (m) {
        if (m[1] === 'pi' || m[1] === 'e' || m[1] === 'deg') return `${line}  →  error: "${m[1]}" is a constant`;
        const v = compile(m[2])(scope);
        scope[m[1]] = v;
        return `${m[1]} = ${show(v)}`;
      }
      return `${line} = ${show(compile(line)(scope))}`;
    } catch (e) {
      return `${line}  →  error: ${e instanceof Error ? e.message : String(e)}`;
    }
  });
}

export const CALC_HELP =
  'Evaluate maths exactly instead of in your head: worked-example numbers, unit conversions, values you put on a visual. ' +
  'One expression per line; "name = expression" keeps a value for later lines. ' +
  'Operators + - * / ^ and parentheses; functions sin cos tan asin acos atan (radians; write 30deg for degrees) sqrt abs exp ln log (base 10) ' +
  'floor ceil round min max sign fact nCr nPr gcd lcm mod; constants pi e.';
