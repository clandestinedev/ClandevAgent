import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

export const uuid = () => crypto.randomUUID();
export const now = () => new Date().toISOString();
export const random = () => randomBytes(32).toString('base64url');
export const digest = value => createHash('sha256').update(value).digest('hex');
export function mac(env, ...parts) {
  if (!env.WORKSPACE_KEY) fail(503, 'api_unavailable');
  return createHmac('sha256', env.WORKSPACE_KEY).update(JSON.stringify(parts)).digest('base64url');
}
export function equal(a, b) {
  const lhs = Buffer.from(a);
  const rhs = Buffer.from(b);
  return lhs.length === rhs.length && timingSafeEqual(lhs, rhs);
}
export function fail(status, code, detail) {
  throw new ApiError(status, code, detail);
}
export class ApiError extends Error {
  constructor(status, code, detail) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}
export function errorCode(error) {
  return error instanceof ApiError ? error.code : 'internal_error';
}
export const json = (value, status = 200) => Response.json(value, {status});
export const empty = () => new Response(null, {status: 204});
export async function handle(fn) {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof ApiError)) console.error('Worker API error', err?.name);
    return err instanceof ApiError
      ? json({code: err.code, detail: err.detail}, err.status)
      : json({code: 'internal_error'}, 500);
  }
}
export async function body(req, limit = 1024 * 1024) {
  if (Number(req.headers.get('Content-Length')) > limit) fail(413, 'file_too_large');
  const data = await req.text();
  if (data.length > limit) fail(413, 'file_too_large');
  const obj = data ? parse(data) : {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail(422, 'validation_error');
  return obj;
}
function parse(data) {
  try { return JSON.parse(data); }
  catch { fail(422, 'validation_error'); }
}
export function field(value, max, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) fail(422, 'validation_error');
  return value.trim();
}
export function stream(run) {
  const encoder = new TextEncoder();
  const channel = new TransformStream();
  const writer = channel.writable.getWriter();
  const send = (type, data) => writer.write(encoder.encode('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n'));
  run(send).catch(() => writer.abort().catch(() => {})).finally(() => writer.close().catch(() => {}));
  return new Response(channel.readable, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
}
