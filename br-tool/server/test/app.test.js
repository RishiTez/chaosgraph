import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';

const app = createApp(loadConfig({ NODE_ENV: 'test', PORT: '0' }));

test('GET /api/health returns ok', async () => {
  const res = await request(app).get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});

test('unknown route returns JSON 404', async () => {
  const res = await request(app).get('/api/nope');
  assert.equal(res.status, 404);
  assert.match(res.body.error.message, /Route not found/);
});

test('malformed JSON returns 400', async () => {
  const res = await request(app).post('/api/health').set('Content-Type', 'application/json').send('{bad');
  assert.equal(res.status, 400);
});

test('invalid PORT throws', () => {
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/);
});

test('production without CORS_ORIGINS throws', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /CORS_ORIGINS/);
});
