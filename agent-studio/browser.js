const { existsSync } = require('node:fs');
const { chromium } = require('playwright');

function launchChromium() {
  const executablePath = process.env.CHROMIUM_PATH ||
    (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  return chromium.launch({ executablePath });
}

class BrowserSession {
  constructor(origins, demoUrl) {
    this.origins = origins;
    this.demoUrl = demoUrl;
  }

  async start() {
    if (this.page) return this.page;
    this.browser = await launchChromium();
    const context = await this.browser.newContext({
      viewport: { width: 1100, height: 760 },
      acceptDownloads: false,
      serviceWorkers: 'block',
    });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      const local = url.origin === new URL(this.demoUrl).origin;
      const permitted = local ? url.href === this.demoUrl : this.origins.has(url.origin);
      return permitted ? route.continue() : route.abort();
    });
    await context.routeWebSocket('**/*', socket => socket.close());
    context.on('page', page => {
      if (this.page && page !== this.page) void page.close().catch(() => {});
    });
    this.page = await context.newPage();
    this.page.setDefaultTimeout(5000);
    return this.page;
  }

  async inspect() {
    const page = await this.start();
    return { url: page.url(), snapshot: (await page.locator('body').ariaSnapshot()).slice(0, 10000) };
  }

  async open(url) {
    const parsed = new URL(url);
    if (!this.origins.has(parsed.origin) || parsed.username || parsed.password) {
      throw new Error('This site is outside the configured browser origins.');
    }
    const page = await this.start();
    await page.goto(parsed.href, { waitUntil: 'domcontentloaded', timeout: 12000 });
    return this.inspect();
  }

  async target(selector) {
    if (!this.page) throw new Error('Open a page first.');
    const locator = this.page.locator(selector);
    if (await locator.count() !== 1) throw new Error('Use a selector matching exactly one element.');
    const element = await locator.elementHandle();
    const label = await element.evaluate(node => [
      node.getAttribute('aria-label') || node.labels?.[0]?.textContent || node.textContent,
      node.getAttribute('href'),
    ].filter(Boolean).join(' · ').trim().slice(0, 500));
    return { element, label };
  }

  async act(action, element, text) {
    if (action === 'fill') await element.fill(text);
    else if (action === 'click') await element.click();
    else throw new Error('Unsupported browser action.');
    return this.inspect();
  }

  async screenshot() {
    return this.page?.screenshot({ type: 'jpeg', quality: 70, timeout: 3000 });
  }

  async close() {
    await this.browser?.close();
    this.browser = null;
    this.page = null;
  }
}

module.exports = { BrowserSession, launchChromium };
