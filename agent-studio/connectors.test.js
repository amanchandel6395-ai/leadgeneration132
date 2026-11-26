const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createConnectors, toCsv } = require('./connectors');
const { createHandoff } = require('./handoff');

test('live lead searches fan out in parallel and preserve successful results after a partial failure', { timeout: 5000 }, async () => {
  let started = 0;
  let release;
  const parallel = new Promise(resolve => { release = resolve; });
  const connectors = createConnectors({
    env: { BRAVE_SEARCH_API_KEY: 'test-key' },
    fetcher: async (url, options) => {
      assert.equal(options.headers['X-Subscription-Token'], 'test-key');
      if (++started === 3) release();
      await parallel;
      const query = url.searchParams.get('q');
      if (query === 'failure') return new Response(null, { status: 429 });
      return Response.json({ web: { results: [
        { title: '=Unsafe formula', url: 'https://www.example.com/one' },
        { title: 'Duplicate', url: 'https://example.com/two' },
        { title: 'Invalid link', url: 'javascript:alert(1)' },
      ] } });
    },
  });
  const saved = [];
  const result = await connectors.findLeads(['first', 'failure', 'third'], {
    log() {},
    save(name, content) { saved.push(content); return { name }; },
  });
  assert.equal(result.leads.length, 1);
  assert.equal(result.failures.length, 1);
  assert.match(saved[0], /'=Unsafe formula/);
  assert.equal(toCsv([['a"b', null]]), '"a""b",""');
});

test('Google Sheets uses PKCE, bounded readonly access, and refreshes expired credentials', async () => {
  const requests = [];
  const connectors = createConnectors({
    port: 8787,
    env: { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret' },
    fetcher: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/token')) {
        const exchange = options.body.get('grant_type');
        return Response.json(exchange === 'authorization_code'
          ? { access_token: 'initial', refresh_token: 'refresh' }
          : { access_token: 'updated' });
      }
      if (options.headers.Authorization === 'Bearer initial') return new Response(null, { status: 401 });
      return Response.json({ values: [['Company', 'Domain'], ['Example', 'example.com']] });
    },
  });
  const flow = connectors.beginGoogle();
  const params = new URL(flow.url).searchParams;
  assert.equal(params.get('state'), flow.state);
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.match(params.get('scope'), /spreadsheets\.readonly$/);
  const session = { google: await connectors.completeGoogle('test-code', flow.verifier) };
  assert.equal(requests[0].options.body.get('code_verifier'), flow.verifier);
  await assert.rejects(connectors.readSheet(session, 'example_sheet', 'A:A'), /explicit range/);
  assert.deepEqual(await connectors.readSheet(session, 'example_sheet', 'Sheet1!A1:B10'),
    [['Company', 'Domain'], ['Example', 'example.com']]);
  assert.equal(session.google.access_token, 'updated');
});

test('phone handoff returns a QR draft and rejects invalid phone numbers', async () => {
  const { image, url } = await createHandoff('whatsapp', '+919876543210', 'A & B');
  assert.equal(url, 'https://wa.me/919876543210?text=A%20%26%20B');
  assert.match(image, /^data:image\/png;base64,/);
  await assert.rejects(createHandoff('sms', '123', 'A'), /international number/);
});
