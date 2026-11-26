const assert = require('node:assert/strict');
const { test } = require('node:test');
const { BrowserSession, launchChromium } = require('./browser');
const { buildApp } = require('./server');
const { execute, runAgent } = require('./engine');

test('coordinator delegates in parallel and uses the result to produce a deliverable', { timeout: 5000 }, async () => {
  let workers = 0;
  let release;
  const parallel = new Promise(resolve => { release = resolve; });
  const files = [];
  const session = {
    history: [], log() {},
    save(name, text) { files.push({ name, text }); return { name }; },
  };
  function call(name, args) {
    return { role: 'assistant', tool_calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
  }
  const model = async (messages, availableTools) => {
    if (!availableTools) {
      if (++workers === 2) release();
      await parallel;
      return { role: 'assistant', content: messages.at(-1).content };
    }
    const last = messages.at(-1);
    if (last.role === 'user') return call('delegate', { jobs: [
      { role: 'Researcher', brief: 'Research output' }, { role: 'Reviewer', brief: 'Review output' },
    ] });
    if (last.tool_call_id === 'delegate') {
      const text = JSON.parse(last.content).map(job => job.answer).join(', ');
      return call('save_artifact', { name: 'report.txt', content: text });
    }
    return { role: 'assistant', content: 'Report ready.' };
  };
  assert.equal(await runAgent(session, 'Make a report', model, []), 'Report ready.');
  assert.deepEqual(files, [{ name: 'report.txt', text: 'Research output, Review output' }]);
  assert.equal(session.history.length, 2);
});

test('browser demo shows approvals, honors denial, and downloads a receipt after approval', { timeout: 40000 }, async () => {
  const server = require('node:http').createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const app = buildApp({ port });
  server.on('request', app);
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.getByText('Demo mode').waitFor();
    await page.getByRole('button', { name: 'Run browser demo' }).click();
    await page.getByRole('button', { name: 'Deny', exact: true }).click();
    await page.getByText('Drafting stopped after you declined the browser action.').waitFor();
    assert.equal(await page.getByRole('link', { name: 'demo-receipt.txt' }).count(), 0);

    await page.getByRole('button', { name: 'New workspace' }).click();
    await page.getByRole('button', { name: 'Run browser demo' }).click();
    await page.getByText('fill · #message').waitFor();
    await page.waitForFunction(() => document.querySelector('#screen').naturalWidth > 0);
    await page.getByRole('button', { name: 'Allow action' }).click();
    await page.getByText('click · #submit').waitFor();
    assert.equal(await page.getByRole('link', { name: 'demo-receipt.txt' }).count(), 0);
    await page.getByRole('button', { name: 'Allow action' }).click();
    const receipt = page.getByRole('link', { name: 'demo-receipt.txt' });
    await receipt.waitFor();
    const [download] = await Promise.all([page.waitForEvent('download'), receipt.click()]);
    assert.equal(download.suggestedFilename(), 'demo-receipt.txt');
    const content = await require('node:fs/promises').readFile(await download.path(), 'utf8');
    assert.match(content, /confirmed your approved submission/);
    await page.getByRole('button', { name: 'Connectors & tools' }).click();
    await page.getByLabel('International number').fill('+919876543210');
    await page.getByLabel('Draft message').fill('Hello from Agent Studio');
    await page.getByRole('button', { name: 'Generate QR' }).click();
    await page.getByRole('img', { name: 'Scan to open the draft on your phone' }).waitFor();
    assert.match(await page.getByRole('link', { name: 'Open on this device' }).getAttribute('href'), /wa\.me/);
    if (process.env.STUDIO_SCREENSHOT) await page.screenshot({ path: process.env.STUDIO_SCREENSHOT });
    await page.getByRole('button', { name: 'Try sample data' }).click();
    await page.getByRole('link', { name: 'example-leads.csv' }).waitFor();
    await page.getByText('Saved 3 unique sample candidates', { exact: false }).waitFor();
  } finally {
    await browser.close();
    await app.closeSessions();
    server.closeAllConnections();
    server.close();
  }
});

test('parallel browser research returns authorized evidence alongside a rejected destination', { timeout: 15000 }, async () => {
  const server = require('node:http').createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<html><body><h1>Company profile</h1></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const demoUrl = origin + '/profile';
  try {
    const results = await execute('research_pages', { urls: [demoUrl, 'https://example.invalid/'] }, {
      browser: new BrowserSession(new Set([origin]), demoUrl), log() {},
    });
    assert.match(results[0].snapshot, /Company profile/);
    assert.match(results[1].error, /outside the configured browser origins/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('local model transport uses the compatible token limit without an API key', async () => {
  const { createModel } = require('./engine');
  let request;
  const server = require('node:http').createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    request = { headers: req.headers, body: JSON.parse(body) };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: 'Model response' } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const apiUrl = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
    const model = createModel({ apiUrl, local: true, model: 'test-model' });
    const response = await model([{ role: 'user', content: 'hello' }]);
    assert.equal(response.content, 'Model response');
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.body.max_tokens, 2500);
    assert.equal(request.body.max_completion_tokens, undefined);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
