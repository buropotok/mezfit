const TOKEN = /[\x20\t\r\n]*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null|[{}\[\],:])/y;
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

export class JsonFailure extends Error {
  constructor(readonly code: 'INVALID_JSON' | 'JSON_LIMIT' | 'INVALID_ENCODING') {
    super(code);
  }
}

// The byte cap is checked by the caller before decoding or buffering. Scan
// before handing the input to JSON.parse so duplicate keys cannot disappear.
export function boundedJson(bytes: Uint8Array): unknown {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new JsonFailure('INVALID_ENCODING');
  }

  const token = new RegExp(TOKEN);
  let offset = 0;
  let count = 0;
  let current = next();
  function next(): string {
    token.lastIndex = offset;
    const match = token.exec(text);
    if (!match) {
      if (/^[\x20\t\r\n]*$/.test(text.slice(offset))) return '';
      throw new JsonFailure('INVALID_JSON');
    }
    offset = token.lastIndex;
    return match[1];
  }
  function take(expected: string): void {
    if (current !== expected) throw new JsonFailure('INVALID_JSON');
    current = next();
  }
  function string(): string {
    if (!current.startsWith('"')) throw new JsonFailure('INVALID_JSON');
    const decoded: unknown = JSON.parse(current);
    if (typeof decoded !== 'string' || LONE_SURROGATE.test(decoded)) throw new JsonFailure('INVALID_JSON');
    if (decoded.length > 512) throw new JsonFailure('JSON_LIMIT');
    current = next();
    return decoded;
  }
  function value(depth: number): void {
    if (depth > 14 || ++count > 768) throw new JsonFailure('JSON_LIMIT');
    if (current === '{' || current === '[') {
      const object = current === '{';
      const end = object ? '}' : ']';
      current = next();
      const keys = new Set<string>();
      let length = 0;
      if (current !== end) {
        do {
          if (++length > (object ? 24 : 32)) throw new JsonFailure('JSON_LIMIT');
          if (object) {
            const key = string();
            if (keys.has(key)) throw new JsonFailure('INVALID_JSON');
            keys.add(key);
            take(':');
          }
          value(depth + 1);
          if (current !== ',') break;
          current = next();
        } while (true);
      }
      take(end);
      return;
    }
    if (current.startsWith('"')) {
      string();
      return;
    }
    if (!['true', 'false', 'null'].includes(current) &&
        (!/^-?[0-9]/.test(current) || !Number.isFinite(Number(current)))) throw new JsonFailure('INVALID_JSON');
    current = next();
  }
  value(0);
  if (current !== '') throw new JsonFailure('INVALID_JSON');
  const parsed: unknown = JSON.parse(text);
  return parsed;
}
