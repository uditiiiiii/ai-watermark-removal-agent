import test from 'node:test';
import assert from 'node:assert/strict';
import { authorize, authError, permitsMutation } from '../src/auth.js';

test('access requires a configured password and valid Basic credentials', () => {
  const password = 'test-fixture-only-27';
  const credentials = value => 'Basic ' + Buffer.from('admin:' + value).toString('base64');
  assert.equal(authorize(null, ''), 503);
  assert.equal(authorize(undefined, password), 401);
  assert.equal(authorize(credentials('incorrect'), password), 401);
  assert.equal(authorize(credentials(password), password), 200);
  assert.match(authError(401).headers.get('www-authenticate'), /^Basic /);
});

test('mutations reject cross-origin browser requests', () => {
  assert.equal(permitsMutation({ origin: 'https://image.example', host: 'image.example' }), true);
  assert.equal(permitsMutation({ origin: 'https://other.example', host: 'image.example' }), false);
  assert.equal(permitsMutation({ fetchSite: 'cross-site' }), false);
});
