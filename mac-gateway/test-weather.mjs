import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCommand } from './src/commands.mjs';

test('weather.current validates missing or empty location', () => {
  assert.throws(() => parseCommand('weather.current', {}), /weather.current location must be a non-empty string/);
  assert.throws(() => parseCommand('weather.current', { location: '   ' }), /weather.current location must be a non-empty string/);
  assert.throws(() => parseCommand('weather.current', { location: 123 }), /weather.current location must be a non-empty string/);
});

test('weather.current calls wttr.in and formats response', async () => {
  const spec = parseCommand('weather.current', { location: '  London  ' });
  assert.equal(spec.command, 'weather.current');
  assert.equal(spec.args.location, 'London');
  
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(url, 'https://wttr.in/London?format=j1');
    return {
      ok: true,
      json: async () => ({
        current_condition: [{
          temp_C: '10',
          temp_F: '51',
          weatherDesc: [{ value: 'Patchy rain nearby' }],
          windspeedKmph: '13',
          humidity: '95'
        }]
      })
    };
  };

  try {
    const result = await spec.run(spec.args, new AbortController().signal);
    assert.equal(result.location, 'London');
    assert.equal(result.temperatureC, '10');
    assert.equal(result.temperatureF, '51');
    assert.equal(result.condition, 'Patchy rain nearby');
    assert.equal(result.windKmph, '13');
    assert.equal(result.humidity, '95');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('weather.current handles wttr.in errors', async () => {
  const spec = parseCommand('weather.current', { location: 'UnknownPlace' });
  
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    return { ok: false, status: 404 };
  };

  try {
    await assert.rejects(() => spec.run(spec.args, new AbortController().signal), /Weather service returned 404/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
