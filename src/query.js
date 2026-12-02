// Requête d'exclusion configurable. Formes acceptées (repris de logseq-myst) :
// requête simple `(and ...)`, bloc `#+BEGIN_QUERY ... #+END_QUERY`, map `{:query [...]}`,
// `:query [...]` seul, Datalog `[:find ...]` ou `:find ...`.

function extractBalanced(text, startIndex) {
  const open = text[startIndex];
  const close = open === '[' ? ']' : open === '(' ? ')' : open === '{' ? '}' : null;
  if (!close) return null;
  let depth = 0;
  for (let i = startIndex; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close) {
      depth--;
      if (depth === 0) return text.slice(startIndex, i + 1);
    }
  }
  return null;
}

export function normalizeQuery(raw) {
  let text = (raw || '').trim();
  if (!text) return null;

  const blockMatch = text.match(/^#\+BEGIN_QUERY\s*([\s\S]*?)\s*#\+END_QUERY\s*$/i);
  if (blockMatch) text = blockMatch[1].trim();

  if (text.startsWith('{') || /^:query\b/.test(text)) {
    const keyIndex = text.search(/:query\b/);
    if (keyIndex === -1) return null;
    const after = text.slice(keyIndex + ':query'.length);
    const bracketIndex = after.search(/[[{(]/);
    if (bracketIndex === -1) return null;
    const extracted = extractBalanced(after, bracketIndex);
    return extracted ? { kind: 'datalog', query: extracted } : null;
  }
  if (text.startsWith('[')) return { kind: 'datalog', query: text };
  if (/^:find\b/.test(text)) return { kind: 'datalog', query: `[${text}]` };
  return { kind: 'simple', query: text };
}

function flattenRows(results) {
  const flat = [];
  for (const row of Array.isArray(results) ? results : []) {
    if (Array.isArray(row)) flat.push(...row);
    else flat.push(row);
  }
  return flat;
}

export function extractUuid(candidate) {
  if (!candidate) return null;
  if (typeof candidate === 'string') return candidate;
  if (typeof candidate !== 'object') return null;
  if (typeof candidate.uuid === 'string') return candidate.uuid;
  const raw = candidate.uuid ?? candidate['block/uuid'] ?? candidate[':block/uuid'];
  if (typeof raw === 'string') return raw;
  if (raw != null && typeof raw.toString === 'function') {
    const s = raw.toString();
    if (s && s !== '[object Object]') return s;
  }
  return null;
}

// Uuids des blocs renvoyés par la requête. Requête vide : ensemble vide.
// Requête invalide : exception, pour ne jamais synchroniser par erreur un projet perso.
export async function runExclusionQuery(raw) {
  const parsed = normalizeQuery(raw);
  if (!parsed) return new Set();
  const results = parsed.kind === 'datalog'
    ? await logseq.DB.datascriptQuery(parsed.query)
    : await logseq.DB.q(parsed.query);
  return new Set(flattenRows(results).map(extractUuid).filter(Boolean));
}
