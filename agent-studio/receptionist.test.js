const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServer } = require('node:http');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { launchChromium } = require('./browser');
const { buildApp } = require('./server');

async function start(options) {
  const app = buildApp(options);
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await app.closeSessions();
    },
  };
}

test('reception desk saves a triaged inquiry, persists it, and reports the updated status', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reception-test-'));
  const database = join(dir, 'desk.sqlite');
  let service = await start({ receptionistDatabase: database, model: async () => ({
    content: JSON.stringify({ category: 'Sales', priority: 'High', summary: 'Quote request', nextStep: 'Assign to Sales' }),
  }) });
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.goto(service.url);
    await page.getByRole('link', { name: 'Reception desk' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Test customer');
    await page.getByLabel('Inquiry details', { exact: true }).fill('Would like a quote');
    await page.getByLabel('Use AI to summarize and route inquiry details').check();
    await page.getByRole('button', { name: 'Save inquiry' }).click();
    await page.getByText('Quote request', { exact: true }).waitFor();
    await page.getByLabel('Status for Test customer').selectOption('Resolved');
    await page.waitForFunction(() => document.querySelector('#resolved').textContent === '1');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export CSV' }).click()]);
    assert.equal(download.suggestedFilename(), 'founder-reception-report.csv');
    const csv = await require('node:fs/promises').readFile(await download.path(), 'utf8');
    assert.match(csv, /"Resolved","Quote request","Assign to Sales"/);
    if (process.env.RECEPTIONIST_SCREENSHOT) await page.screenshot({ path: process.env.RECEPTIONIST_SCREENSHOT });
    await service.close();
    service = await start({ receptionistDatabase: database });
    const inbox = await (await fetch(service.url + '/api/receptionist')).json();
    assert.equal(inbox.inquiries[0].status, 'Resolved');
    assert.equal(inbox.inquiries[0].category, 'Sales');
  } finally {
    await browser.close();
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('remote receptionist requires authentication before serving inbox or reports', async () => {
  const service = await start({ receptionistLogin: true, receptionistPassword: 'test-pass' });
  try {
    const denied = await fetch(service.url + '/api/receptionist');
    assert.equal(denied.status, 401);
    const allowed = await fetch(service.url + '/api/receptionist', { headers: {
      Authorization: 'Basic ' + Buffer.from('owner:test-pass').toString('base64'),
    } });
    assert.equal(allowed.status, 200);
  } finally {
    await service.close();
  }
});
