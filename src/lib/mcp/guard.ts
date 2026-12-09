// MCP input guard. myjunto only ever accepts ticker symbols (and the other
// public filters on these tools) — never positions, sizes, cost basis,
// balances, or account data.
//
// Every tool is registered here. `loggableArgs` is the only object that may
// be written to mcp_calls.args: allowlisted fields after they have been
// validated, or `{ error_code }` when the call is rejected. Raw arguments
// are never returned. A new tool (including get_changes) must add a spec
// below; until it does, its arguments are rejected and nothing from them
// is logged.

import { escapeLike } from '@/lib/like';
import { PHASES } from '@/lib/technicals/phase';

export { escapeLike };

export const JSONRPC_INVALID_REQUEST = -32600;
export const JSONRPC_INVALID_PARAMS = -32602;
export const JSONRPC_INTERNAL = -32603;
/** Implementation-defined server error. HTTP status on the wire is 429. */
export const JSONRPC_RATE_LIMITED = -32029;

export const MAX_BATCH = 20;
export const MCP_REQUESTS_PER_MINUTE = 60;

/** Canonical, lower-case names. Matching is case-insensitive; `-` and spaces fold to `_`. */
export const POSITION_FIELDS = [
  'qty',
  'quantity',
  'shares',
  'cost_basis',
  'basis',
  'weight',
  'value',
  'balance',
  'account',
  'position',
  'positions',
  'holding',
  'holdings',
  'portfolio',
] as const;

const POSITION_FIELD_SET = new Set<string>(POSITION_FIELDS);

export const CROWDS = ['bullish', 'bearish', 'split', 'quiet'] as const;

const SORT_KEYS = ['voices', 'net', 'r20', 'r60', 'd50', 'd200', 'offHigh', 'phase_since'] as const;
const KINDS = ['name', 'etf'] as const;

/**
 * One ticker/theme grammar for the connector and for DB lookups.
 * Same `:()` that query and sector labels allow, long enough for a 0x address
 * and a chain-prefixed contract. Case is folded only for the test.
 * `%`, `"`, and `,` are not in the class. A bare `_` fails the first character.
 */
export const TICKER_MAX = 64;
export const TICKER_RE = /^[A-Z0-9][A-Z0-9 .&/+_():-]{0,63}$/;

/**
 * True for a symbol or theme this grammar accepts, in any case.
 * `%`, `"`, and `,` are rejected so they cannot change a filter.
 * `_` inside a name (data_centers) is allowed and must be passed through escapeLike.
 */
export function isAllowedTicker(raw: string): boolean {
  const stripped = String(raw ?? '').trim().replace(/^\$+/, '');
  if (!stripped || stripped === '_' || stripped.length > TICKER_MAX || /[%",]/.test(stripped)) return false;
  return TICKER_RE.test(stripped.toUpperCase());
}
const HANDLE_RE = /^[a-z0-9_]{1,32}$/;
const LENS_RE = /^(?:junto:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|engine:[a-z0-9-]{1,48}|screen:[a-z0-9-]{1,48})$/;
// Nasdaq industry labels use ":", "(", and ")" ("Biotechnology: Pharmaceutical
// Preparations", "Beverages (Production/Distribution)"). Length is capped separately.
const TEXT_RE = /^[A-Za-z0-9][A-Za-z0-9 .&/+,'_:()-]{0,63}$/;

const SAFE_CLIENT_MESSAGE = /^(?:ticker is required|handle is required|Unknown lens|Unknown lens "[a-z0-9:-]{1,80}"\. Call list_lenses for ids\.)$/;

const MAX_DEPTH = 8;
const MAX_NODES = 80;
const MAX_KEYS = 32;
const MAX_ARRAY = 50; // get_changes / get_tickers accept up to 50 tickers

type EnumField = { type: 'enum'; description: string; values: readonly string[] };
type StringField = {
  type: 'string';
  description: string;
  maxLength: number;
  normalize: 'ticker' | 'handle' | 'lens' | 'query';
};
type IntField = { type: 'integer'; description: string; minimum: number; maximum: number };
type BoolField = { type: 'boolean'; description: string };
type EnumArrayField = { type: 'enum-array'; description: string; values: readonly string[]; maxItems: number };
type LabelArrayField = { type: 'label-array'; description: string; maxItems: number; maxLength: number };
type TickerArrayField = { type: 'ticker-array'; description: string; maxItems: number };
type IsoField = { type: 'iso'; description: string; maxLength: number };
type Field = EnumField | StringField | IntField | BoolField | EnumArrayField | LabelArrayField | TickerArrayField | IsoField;

interface ToolSpec {
  name: string;
  required: readonly string[];
  fields: Record<string, Field>;
}

const SCREEN_FIELDS: Record<string, Field> = {
  phase: { type: 'enum-array', description: 'Name trend phase(s) to include.', values: PHASES, maxItems: 8 },
  sector_phase: { type: 'enum-array', description: "Sector ETF phase(s) (e.g. XLK's phase for a tech stock).", values: PHASES, maxItems: 8 },
  industry_phase: { type: 'enum-array', description: 'Industry ETF phase(s) (SMH, IGV, XBI…).', values: PHASES, maxItems: 8 },
  crowd: { type: 'enum-array', description: 'Crowd lean of tracked voices.', values: CROWDS, maxItems: 8 },
  sector: { type: 'label-array', description: 'Sector names, e.g. Technology, Health Care, Crypto, Energy, Finance.', maxItems: 20, maxLength: 64 },
  kind: { type: 'enum', description: 'Single names only, or index/sector/industry ETFs only.', values: KINDS },
  smart_money_only: { type: 'boolean', description: 'Only names where a smart-money voice holds a live view.' },
  turned_within_days: { type: 'integer', description: 'Only names whose phase changed within this many days.', minimum: 1, maximum: 60 },
  query: { type: 'string', description: 'Substring match on ticker or industry.', maxLength: 64, normalize: 'query' },
  sort: { type: 'enum', description: 'Sort key (default voices = most-discussed).', values: SORT_KEYS },
  ascending: { type: 'boolean', description: 'Sort ascending (default descending).' },
  limit: { type: 'integer', description: 'Max rows (default 25).', minimum: 1, maximum: 100 },
};

const TOOL_SPECS = {
  screen_tickers: {
    name: 'screen_tickers',
    required: [],
    fields: SCREEN_FIELDS,
  },
  get_ticker: {
    name: 'get_ticker',
    required: ['ticker'],
    fields: {
      ticker: { type: 'string', description: 'Symbol, e.g. NVDA, BTC, XLE.', maxLength: 40, normalize: 'ticker' },
    },
  },
  get_market: {
    name: 'get_market',
    required: [],
    fields: {},
  },
  list_lenses: {
    name: 'list_lenses',
    required: [],
    fields: {},
  },
  get_lens_signals: {
    name: 'get_lens_signals',
    required: ['lens'],
    fields: {
      lens: { type: 'string', description: 'Lens id from list_lenses, e.g. junto:<uuid>, engine:hl-top-traders, screen:fresh-turns-up.', maxLength: 64, normalize: 'lens' },
      days: { type: 'integer', description: 'Look-back window in days (default 7).', minimum: 1, maximum: 60 },
      limit: { type: 'integer', description: 'Max signals (default 50).', minimum: 1, maximum: 200 },
    },
  },
  get_changes: {
    name: 'get_changes',
    required: ['tickers'],
    fields: {
      tickers: { type: 'ticker-array', description: 'Ticker symbols only (max 50), e.g. ["NVDA","BTC"]. No sizes, weights or cost basis.', maxItems: 50 },
      since: { type: 'iso', description: 'ISO date/timestamp to start from (default 7 days ago, max 30-day window). Omit when passing cursor.', maxLength: 40 },
      cursor: { type: 'iso', description: 'next_cursor from your previous get_changes call.', maxLength: 80 },
      until: { type: 'iso', description: 'ISO timestamp to end at (default now).', maxLength: 40 },
    },
  },
  get_tickers: {
    name: 'get_tickers',
    required: ['tickers'],
    fields: {
      tickers: { type: 'ticker-array', description: 'Ticker symbols only (max 50), e.g. ["NVDA","BTC"]. No sizes, weights or cost basis.', maxItems: 50 },
      voices_per_ticker: { type: 'integer', description: 'Max voices listed per ticker (default 5). Counts and crowd lean always cover all voices.', minimum: 0, maximum: 25 },
    },
  },
  get_source: {
    name: 'get_source',
    required: ['handle'],
    fields: {
      handle: { type: 'string', description: 'X handle, with or without @.', maxLength: 40, normalize: 'handle' },
    },
  },
} satisfies Record<string, ToolSpec>;

export type McpToolName = keyof typeof TOOL_SPECS;
export const MCP_TOOL_NAMES = Object.keys(TOOL_SPECS) as McpToolName[];

function lookupSpec(name: string): ToolSpec | undefined {
  return (MCP_TOOL_NAMES as readonly string[]).includes(name) ? TOOL_SPECS[name as McpToolName] : undefined;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    additionalProperties: false;
    properties: Record<string, unknown>;
    required?: string[];
  };
}

function fieldSchema(field: Field): Record<string, unknown> {
  switch (field.type) {
    case 'string':
      return { type: 'string', maxLength: field.maxLength, description: field.description };
    case 'integer':
      return { type: 'integer', minimum: field.minimum, maximum: field.maximum, description: field.description };
    case 'boolean':
      return { type: 'boolean', description: field.description };
    case 'enum':
      return { type: 'string', enum: [...field.values], description: field.description };
    case 'enum-array':
      return {
        type: 'array',
        maxItems: field.maxItems,
        items: { type: 'string', enum: [...field.values] },
        description: field.description,
      };
    case 'label-array':
      return {
        type: 'array',
        maxItems: field.maxItems,
        items: { type: 'string', maxLength: field.maxLength },
        description: field.description,
      };
    case 'ticker-array':
      return {
        type: 'array',
        minItems: 1,
        maxItems: field.maxItems,
        items: { type: 'string', maxLength: TICKER_MAX },
        description: field.description,
      };
    case 'iso':
      return { type: 'string', maxLength: field.maxLength, description: field.description };
  }
}

function toTool(spec: ToolSpec): McpTool {
  const properties: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(spec.fields)) properties[key] = fieldSchema(field);
  const inputSchema: McpTool['inputSchema'] = {
    type: 'object',
    additionalProperties: false,
    properties,
  };
  if (spec.required.length) inputSchema.required = [...spec.required];
  // Client-facing prose is applied in src/app/api/mcp/route.ts (TOOL_DESCRIPTIONS).
  return { name: spec.name, description: spec.name, inputSchema };
}

export const MCP_TOOLS: McpTool[] = Object.values(TOOL_SPECS).map(toTool);

export function positionDataMessage(fields: readonly string[]): string {
  return `myjunto only accepts ticker symbols - never position data. Remove: ${fields.join(', ')}.`;
}

function canonicalField(key: string): string {
  return key.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function safeKey(key: string): string {
  const cleaned = key.replace(/[^\w.:-]/g, '?').slice(0, 40);
  return cleaned || '?';
}

interface Scan {
  fields: string[];
  tooLarge: boolean;
}

/** Walk a JSON value for position-like keys. Fail closed when the value is absurdly large. */
export function scanForPositionFields(value: unknown): Scan {
  const found = new Set<string>();
  let nodes = 0;
  let tooLarge = false;

  const walk = (current: unknown, depth: number) => {
    if (tooLarge) return;
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) {
      tooLarge = true;
      return;
    }
    if (typeof current === 'string') return;
    if (Array.isArray(current)) {
      if (current.length > MAX_ARRAY) {
        tooLarge = true;
        return;
      }
      for (const item of current) walk(item, depth + 1);
      return;
    }
    if (!current || typeof current !== 'object') return;
    const keys = Object.keys(current);
    if (keys.length > MAX_KEYS) tooLarge = true;
    for (const key of keys) {
      if (key.length > 64) tooLarge = true;
      const canonical = canonicalField(key);
      if (POSITION_FIELD_SET.has(canonical)) found.add(canonical);
      walk((current as Record<string, unknown>)[key], depth + 1);
    }
  };

  walk(value, 0);
  return { fields: [...found].sort(), tooLarge };
}

type ParseResult =
  | { ok: true; omit: true }
  | { ok: true; omit?: false; value: unknown }
  | { ok: false; message: string };

function fail(message: string): ParseResult {
  return { ok: false, message };
}

function parseTicker(value: unknown): ParseResult {
  if (typeof value !== 'string') return fail('ticker must be a string');
  const trimmed = value.trim();
  if (!trimmed) return fail('ticker is required');
  const stripped = trimmed.replace(/^\$+/, '');
  if (!stripped) return fail('ticker is required');
  const upper = stripped.toUpperCase();
  if (value.length > TICKER_MAX + 4 || upper.length > TICKER_MAX || !TICKER_RE.test(upper)) {
    return fail(`ticker must be a symbol or theme up to ${TICKER_MAX} characters`);
  }
  return { ok: true, value: upper };
}

function parseHandle(value: unknown): ParseResult {
  if (typeof value !== 'string') return fail('handle must be a string');
  const trimmed = value.trim();
  if (!trimmed) return fail('handle is required');
  const stripped = trimmed.replace(/^@+/, '');
  if (!stripped) return fail('handle is required');
  const handle = stripped.toLowerCase();
  if (value.length > 40 || handle.length > 32 || !HANDLE_RE.test(handle)) {
    return fail('handle must be an X handle up to 32 characters');
  }
  return { ok: true, value: handle };
}

function parseLens(value: unknown): ParseResult {
  if (typeof value !== 'string') return fail('lens must be a string');
  const trimmed = value.trim();
  if (!trimmed) return fail('lens is required');
  const id = trimmed.toLowerCase();
  if (trimmed.length > 64 || !LENS_RE.test(id)) return fail('lens must be a lens id from list_lenses');
  return { ok: true, value: id };
}

function parseQuery(value: unknown): ParseResult {
  if (typeof value !== 'string') return fail('query must be a string');
  if (value.length > 80) return fail('query must be 64 characters or fewer');
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, omit: true };
  if (trimmed.length > 64 || !TEXT_RE.test(trimmed)) {
    return fail('query must be 64 characters or fewer and use letters, numbers, and simple punctuation');
  }
  return { ok: true, value: trimmed };
}

function parseStringField(key: string, field: StringField, value: unknown): ParseResult {
  switch (field.normalize) {
    case 'ticker':
      return parseTicker(value);
    case 'handle':
      return parseHandle(value);
    case 'lens':
      return parseLens(value);
    case 'query':
      return parseQuery(value);
    default:
      return fail(`${key} must be a string`);
  }
}

function parseField(key: string, field: Field, value: unknown): ParseResult {
  switch (field.type) {
    case 'string':
      return parseStringField(key, field, value);
    case 'integer': {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < field.minimum || value > field.maximum) {
        return fail(`${key} must be an integer from ${field.minimum} to ${field.maximum}`);
      }
      return { ok: true, value };
    }
    case 'boolean':
      if (typeof value !== 'boolean') return fail(`${key} must be a boolean`);
      return { ok: true, value };
    case 'enum':
      if (typeof value !== 'string' || !field.values.includes(value)) {
        return fail(`${key} must be one of: ${field.values.join(', ')}`);
      }
      return { ok: true, value };
    case 'enum-array': {
      if (!Array.isArray(value)) return fail(`${key} must be an array of: ${field.values.join(', ')}`);
      if (value.length > field.maxItems) return fail(`${key} has too many items`);
      for (const item of value) {
        if (typeof item !== 'string' || !field.values.includes(item)) return fail(`${key} contains an invalid value`);
      }
      return { ok: true, value: value.slice() };
    }
    case 'label-array': {
      if (!Array.isArray(value)) return fail(`${key} must be an array of strings`);
      if (value.length > field.maxItems) return fail(`${key} has too many items`);
      const out: string[] = [];
      for (const item of value) {
        if (typeof item !== 'string') return fail(`${key} contains an invalid value`);
        const trimmed = item.trim();
        if (!trimmed || trimmed.length > field.maxLength || !TEXT_RE.test(trimmed)) return fail(`${key} contains an invalid value`);
        out.push(trimmed);
      }
      return { ok: true, value: out };
    }
    case 'ticker-array': {
      if (!Array.isArray(value) || value.length === 0) return fail(`${key} must be a non-empty array of ticker symbols`);
      if (value.length > field.maxItems) return fail(`at most ${field.maxItems} ${key} per call - split into batches`);
      const out: string[] = [];
      for (const item of value) {
        const t = parseTicker(item);
        if (!t.ok) return fail(`${key} must contain only ticker symbols`);
        if (!t.omit && !out.includes(t.value as string)) out.push(t.value as string);
      }
      return { ok: true, value: out };
    }
    case 'iso': {
      if (typeof value !== 'string' || !value.trim() || value.length > field.maxLength || !/^[\w.:+-]+$/.test(value.trim())) {
        return fail(`${key} must be an ISO date/timestamp`);
      }
      return { ok: true, value: value.trim() };
    }
  }
}

function copyLogValue(value: unknown): unknown {
  return Array.isArray(value) ? value.slice() : value;
}

export interface GuardOk {
  ok: true;
  tool: string;
  code: null;
  message: null;
  args: Record<string, unknown>;
  logArgs: Record<string, unknown>;
  lens: string | null;
}

export interface GuardReject {
  ok: false;
  tool: string;
  code: number;
  message: string;
  args: null;
  logArgs: { error_code: number };
  lens: null;
}

export type GuardResult = GuardOk | GuardReject;

function reject(tool: string, code: number, message: string): GuardReject {
  return { ok: false, tool, code, message, args: null, logArgs: { error_code: code }, lens: null };
}

export function displayToolName(name: unknown): string {
  if (typeof name !== 'string') return 'unknown';
  if (Object.prototype.hasOwnProperty.call(TOOL_SPECS, name)) return name;
  if (name.length <= 40 && /^[a-z0-9_]+$/.test(name)) return name;
  return 'unknown';
}

/**
 * Validate one tools/call params object. Position-like fields anywhere in
 * `params` (including nested values) reject the call before any other check.
 */
export function guardToolCall(params: unknown): GuardResult {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return reject('unknown', JSONRPC_INVALID_PARAMS, 'arguments must be an object');
  }
  const record = params as Record<string, unknown>;
  const tool = displayToolName(record.name);
  const scan = scanForPositionFields(record);
  if (scan.fields.length) return reject(tool, JSONRPC_INVALID_PARAMS, positionDataMessage(scan.fields));
  if (scan.tooLarge) return reject(tool, JSONRPC_INVALID_PARAMS, 'arguments are too large');

  const spec = lookupSpec(tool);
  if (!spec || record.name !== tool) return reject(tool, JSONRPC_INVALID_PARAMS, `Unknown tool: ${tool}`);

  let rawArgs = record.arguments;
  if (rawArgs == null) rawArgs = {};
  if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return reject(tool, JSONRPC_INVALID_PARAMS, 'arguments must be an object');
  }
  const argsIn = rawArgs as Record<string, unknown>;
  const allowed = Object.keys(spec.fields);
  const unknown = Object.keys(argsIn).filter((key) => !allowed.includes(key));
  if (unknown.length) {
    const shown = unknown.slice(0, 8).map(safeKey).join(', ');
    const more = unknown.length > 8 ? ` (+${unknown.length - 8} more)` : '';
    return reject(tool, JSONRPC_INVALID_PARAMS, `Unknown argument(s): ${shown}${more}. Allowed: ${allowed.join(', ') || '(none)'}.`);
  }

  const args: Record<string, unknown> = {};
  const logArgs: Record<string, unknown> = {};
  const required = new Set(spec.required);
  for (const key of allowed) {
    if (!Object.hasOwn(argsIn, key)) {
      if (required.has(key)) return reject(tool, JSONRPC_INVALID_PARAMS, `${key} is required`);
      continue;
    }
    const parsed = parseField(key, spec.fields[key], argsIn[key]);
    if (!parsed.ok) return reject(tool, JSONRPC_INVALID_PARAMS, parsed.message);
    if (parsed.omit) continue;
    args[key] = copyLogValue(parsed.value);
    // get_changes tickers may mirror a private watchlist/portfolio: log the count, never the symbols.
    if (spec.fields[key].type === 'ticker-array') logArgs[`${key}_count`] = (parsed.value as string[]).length;
    else logArgs[key] = copyLogValue(parsed.value);
  }

  const lens = tool === 'get_lens_signals' && typeof args.lens === 'string' ? args.lens : null;
  return { ok: true, tool, code: null, message: null, args, logArgs, lens };
}

/** mcp_calls.args payload. Never the caller's object, and never an unlisted field. */
export function loggableArgs(tool: string, args: unknown): Record<string, unknown> {
  return guardToolCall({ name: tool, arguments: args ?? {} }).logArgs;
}

export function oversizedBatch(body: unknown): { code: number; message: string } | null {
  if (!Array.isArray(body) || body.length <= MAX_BATCH) return null;
  return { code: JSONRPC_INVALID_REQUEST, message: `Batch exceeds maximum of ${MAX_BATCH} requests.` };
}

/**
 * Text that is safe to put in a tool error. Database errors stay on the server.
 */
export function clientErrorText(error: unknown): string {
  if (error instanceof Error && SAFE_CLIENT_MESSAGE.test(error.message)) return error.message;
  return 'Request failed';
}

export function safeClientLabel(parts: unknown[]): string | null {
  const text = parts
    .filter((part): part is string => typeof part === 'string')
    .join(' ')
    .replace(/[^\x20-\x7E]/g, '')
    .slice(0, 80)
    .trim();
  return text || null;
}
