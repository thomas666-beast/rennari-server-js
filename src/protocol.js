import { encode, decode } from '@msgpack/msgpack';

export const DEFAULT_MAX_BYTES = 64 * 1024;

const EVENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const NSP_RE = /^\/[A-Za-z0-9_.:/-]{0,63}$/;
const ID_RE = /^[0-9]{1,20}$/;
const OFFSET_RE = /^[0-9]+$/;

export function validEventName(name) {
  return typeof name === 'string' && EVENT_RE.test(name);
}

export function validId(id) {
  if (id === undefined || id === null) return false;
  return ID_RE.test(String(id));
}

export function validOffset(o) {
  if (o === undefined || o === null) return false;
  return OFFSET_RE.test(String(o));
}

export function validNamespaceName(name) {
  return typeof name === 'string' && NSP_RE.test(name);
}

function checkSerializer(s) {
  const v = s ?? 'msgpack';
  if (v !== 'msgpack' && v !== 'json') throw new Error(`unsupported serializer '${v}'`);
  return v;
}

export function encodeFrame(event, payload, opts = {}) {
  if (!validEventName(event)) throw new Error('encodeFrame: invalid event name');
  const serializer = checkSerializer(opts.serializer);
  const frame = { e: event, d: payload };

  if (opts.id !== undefined && opts.id !== null) {
    if (!validId(opts.id)) throw new Error('encodeFrame: invalid id');
    frame.id = Number(opts.id);
  }
  if (opts.offset !== undefined && opts.offset !== null) {
    if (!validOffset(opts.offset)) throw new Error('encodeFrame: invalid offset');
    frame.o = Number(opts.offset);
  }
  if (opts.namespace !== undefined && opts.namespace !== null && opts.namespace !== '/') {
    if (!validNamespaceName(opts.namespace)) throw new Error('encodeFrame: invalid namespace');
    frame.n = opts.namespace;
  }

  if (serializer === 'json') return new TextEncoder().encode(JSON.stringify(frame));
  return encode(frame);
}

export function decodeFrame(bytes, opts = {}) {
  if (bytes === undefined || bytes === null) return null;
  let buf;
  if (bytes instanceof Uint8Array) buf = bytes;
  else if (bytes instanceof ArrayBuffer) buf = new Uint8Array(bytes);
  else return null;

  const max = opts.max_bytes ?? DEFAULT_MAX_BYTES;
  if (buf.length > max) return null;

  const serializer = checkSerializer(opts.serializer);

  let frame;
  try {
    if (serializer === 'json') frame = JSON.parse(new TextDecoder().decode(buf));
    else frame = decode(buf);
  } catch (_e) {
    return null;
  }

  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return null;
  if (!validEventName(frame.e)) return null;
  if (!Object.prototype.hasOwnProperty.call(frame, 'd')) return null;

  if (Object.prototype.hasOwnProperty.call(frame, 'o')) {
    if (!validOffset(frame.o)) return null;
    frame.o = Number(frame.o);
  }
  if (Object.prototype.hasOwnProperty.call(frame, 'id')) {
    if (!validId(frame.id)) return null;
    frame.id = Number(frame.id);
  }
  if (Object.prototype.hasOwnProperty.call(frame, 'n')) {
    if (!validNamespaceName(frame.n)) return null;
  }

  return frame;
}
