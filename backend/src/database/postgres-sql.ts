// Translate the existing repository SQL dialect at the Postgres boundary. SQL
// structure comes from repository code. Request data remains a bound value.
export function postgresSql(sql: string): string {
  const ignoreConflict = /^\s*INSERT OR IGNORE\b/i.test(sql);
  const source = sql
    .replace(/^\s*INSERT OR IGNORE\b/i, 'INSERT')
    .replace(
      /\bMIN\(auth_throttles\.attempts\s*\+\s*1,/gi,
      'LEAST(auth_throttles.attempts+1,',
    )
    .replace(
      /\b([a-z_]+\.[a-z_]+) COLLATE NOCASE\b/gi,
      `translate($1,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz') COLLATE "C"`,
    );
  const tokens =
    source.match(/'(?:[^']|'')*'|"(?:[^"]|"")*"|[A-Za-z_][\w$]*|\S|\s+/g) ?? [];
  let parameter = 0;
  let cursor = 0;

  const call = (name: string, args: string[]): string => {
    const [first, second, third] = args;
    switch (name) {
      case 'json_object':
        return `CAST(jsonb_build_object(${args.join(',')}) AS text)`;
      case 'json':
        return `CAST(${first} AS jsonb)`;
      case 'json_extract':
        return `(CAST(${first} AS jsonb) #>> string_to_array(substr(${second},3),'.'))`;
      case 'json_set':
        return `CAST(jsonb_set(CAST(${first} AS jsonb),string_to_array(substr(${second},3),'.'),to_jsonb(${third.trimStart().startsWith("'") ? `CAST(${third} AS text)` : third})) AS text)`;
      case 'json_each':
        return `jsonb_array_elements(CAST(${first} AS jsonb))`;
      case 'unixepoch':
        return 'CAST(floor(extract(epoch FROM statement_timestamp())) AS bigint)';
      case 'julianday':
        return `(extract(epoch FROM CAST(${first} AS timestamp))/86400+2440587.5)`;
      default:
        throw new Error(`Unsupported SQL function ${name}`);
    }
  };

  function read(stopAtSeparator = false): string {
    let output = '';
    while (cursor < tokens.length) {
      const token = tokens[cursor];
      if (stopAtSeparator && (token === ',' || token === ')')) break;
      cursor++;
      if (token === '?') {
        const reference = `$${++parameter}`;
        output += /^\s*IS\s+(?:NOT\s+)?NULL\b/i.test(
          tokens.slice(cursor).join(''),
        )
          ? `CAST(${reference} AS text)`
          : reference;
      } else if (token === '(') {
        output += '(';
        do {
          output += read(true);
          output += tokens[cursor++] ?? '';
        } while (tokens[cursor - 1] === ',');
      } else if (
        /^(?:json_object|json|json_extract|json_set|json_each|unixepoch|julianday)$/i.test(
          token,
        ) &&
        tokens[cursor] === '('
      ) {
        cursor++;
        const args: string[] = [];
        do {
          args.push(read(true));
        } while (tokens[cursor++] === ',');
        output += call(token.toLowerCase(), args);
      } else if (/^integer$/i.test(token)) {
        output += 'bigint';
      } else if (/^[a-z_][a-z0-9_]*[A-Z][A-Za-z0-9_]*$/.test(token)) {
        output += `"${token}"`;
      } else {
        output += token;
      }
    }
    return output;
  }

  const result = read();
  return ignoreConflict ? `${result.trimEnd()} ON CONFLICT DO NOTHING` : result;
}
