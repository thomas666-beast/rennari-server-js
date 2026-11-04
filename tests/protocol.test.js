import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFrame, encodeFrame, validEventName, validNamespaceName } from '../src/protocol.js';

function fromHex(hex) {
  return Uint8Array.from(hex.match(/../g).map(b => parseInt(b, 16)));
}

test('decode Perl fixture: smile msgpack', () => {
  const hex = '82a165a5736d696c65a16481a16e01';
  assert.deepEqual(decodeFrame(fromHex(hex)), { e: 'smile', d: { n: 1 } });
});

test('decode Perl fixture: smile msgpack with id', () => {
  const hex = '83a16481a16e01a269642aa165a5736d696c65';
  assert.deepEqual(decodeFrame(fromHex(hex)), { e: 'smile', d: { n: 1 }, id: 42 });
});

test('decode Perl fixture: smile msgpack with offset', () => {
  const hex = '83a165a5736d696c65a16f07a16481a16e01';
  assert.deepEqual(decodeFrame(fromHex(hex)), { e: 'smile', d: { n: 1 }, o: 7 });
});

test('decode Perl fixture: chat msgpack', () => {
  const hex = '82a16481a474657874a568656c6c6fa165a463686174';
  assert.deepEqual(decodeFrame(fromHex(hex)), { e: 'chat', d: { text: 'hello' } });
});

test('decode Perl fixture: nsp:switch msgpack', () => {
  const hex = '82a165aa6e73703a737769746368a16481a46e616d65a52f63686174';
  assert.deepEqual(decodeFrame(fromHex(hex)), { e: 'nsp:switch', d: { name: '/chat' } });
});

test('encodeFrame/decodeFrame round-trip msgpack', () => {
  assert.deepEqual(decodeFrame(encodeFrame('smile', { n: 1 })), { e: 'smile', d: { n: 1 } });
});

test('encodeFrame/decodeFrame round-trip json', () => {
  assert.deepEqual(
    decodeFrame(encodeFrame('chat', { text: 'hi' }, { serializer: 'json' }), { serializer: 'json' }),
    { e: 'chat', d: { text: 'hi' } }
  );
});

test('round-trip with namespace', () => {
  const bytes = encodeFrame('hello', { n: 1 }, { namespace: '/chat' });
  const frame = decodeFrame(bytes);
  assert.equal(frame.n, '/chat');
});

test('validEventName', () => {
  assert.equal(validEventName('smile'), true);
  assert.equal(validEventName('bad\n'), false);
  assert.equal(validEventName(''), false);
});

test('validNamespaceName', () => {
  assert.equal(validNamespaceName('/chat'), true);
  assert.equal(validNamespaceName('chat'), false);
  assert.equal(validNamespaceName('/a/b'), true);
});

test('decodeFrame rejects garbage', () => {
  assert.equal(decodeFrame(new Uint8Array([0xff, 0xff, 0xff])), null);
});
