// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderLoginHeader } from './order-login.ts';

const login = 'aB3'.repeat(21) + 'Z'; // 64 letters and digits, made up

test('a signed-in shopper: the order carries the login', () => {
  assert.equal(login.length, 64);
  assert.deepEqual(orderLoginHeader(login, false), { Authorization: `Bearer ${login}` });
});

test('nobody signed in: no header at all', () => {
  assert.deepEqual(orderLoginHeader(null, false), {});
  assert.deepEqual(orderLoginHeader(undefined, false), {});
  assert.deepEqual(orderLoginHeader('', false), {});
});

test('a landing-pages-only build has no accounts', () => {
  assert.deepEqual(orderLoginHeader(login, true), {});
});

test('anything the API could not have issued is left out, never sent', () => {
  for (const bad of [
    login.slice(1),
    `${login}a`,
    `${login}\n`,
    ` ${login}`,
    `${login.slice(1)}-`,
    `${login.slice(1)}আ`, // a header a browser refuses to send
    `12|${login}`,
    'undefined',
    'null',
  ]) {
    assert.deepEqual(orderLoginHeader(bad, false), {}, JSON.stringify(bad));
  }
  assert.deepEqual(orderLoginHeader({} as never, false), {});
});
