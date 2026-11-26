const express = require('express');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { BrowserSession } = require('./browser');
const { modelFromEnvironment, execute, runAgent } = require('./engine');
const { createConnectors, toCsv } = require('./connectors');
const { mountReceptionist } = require('./receptionist');
const { createHandoff } = require('./handoff');

function buildApp({ model, port = 8787, connectorOptions, receptionistDatabase, receptionistLogin, receptionistPassword } = {}) {
  const app = express();
  const demoUrl = `http://127.0.0.1:${port}/demo-form`;
  const origins = new Set([new URL(demoUrl).origin]);
  for (const value of (process.env.AGENT_BROWSER_ORIGINS || '').split(',').filter(Boolean)) {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.origin !== value.trim()) {
      throw new Error('AGENT_BROWSER_ORIGINS requires exact HTTPS origins.');
    }
    origins.add(url.origin);
  }
  const sessions = new Map();
  const connectors = createConnectors({ port, ...connectorOptions });
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.get('X-Agent-Studio') !== '1') return res.sendStatus(403);
    next();
  });
  const closeReceptionist = mountReceptionist(app, { model, database: receptionistDatabase, requireLogin: receptionistLogin, password: receptionistPassword });
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/demo-form', (_req, res) => res.sendFile(path.join(__dirname, 'demo-form.html')));
  app.get('/api/status', (_req, res) => res.json({ model: Boolean(model), origins: [...origins] }));

  app.post('/api/sessions', (_req, res) => {
    if (sessions.size >= 8) {
      const oldest = [...sessions].find(([, session]) => !session.running);
      if (!oldest) return res.status(429).json({ error: 'All sessions are busy.' });
      sessions.delete(oldest[0]);
      void oldest[1].browser.close().catch(() => {});
    }
    const id = randomUUID();
    const browser = new BrowserSession(origins, demoUrl);
    const session = {
      browser, connectors, history: [], events: [], files: new Map(), pending: null, running: false,
      log(actor, text, kind = 'activity') {
        this.events.push({ actor, text, kind, time: Date.now() });
        if (this.events.length > 300) this.events.shift();
      },
      approve(action) {
        return new Promise(resolve => {
          const id = randomUUID();
          const timer = setTimeout(() => this.finishApproval(false), 180000);
          this.pending = { id, action, resolve, timer };
          this.log('Browser', 'Waiting for your approval.');
        });
      },
      finishApproval(allow) {
        const pending = this.pending;
        if (!pending) return;
        this.pending = null;
        clearTimeout(pending.timer);
        this.log('You', allow ? 'Approved the browser action.' : 'Denied the browser action.');
        pending.resolve(allow);
      },
      save(name, content) {
        if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,70}\.(csv|md|txt)$/i.test(name) ||
            typeof content !== 'string' || content.length > 120000 || this.files.size >= 30) {
          throw new Error('Use a short CSV, Markdown, or text filename and at most 120,000 characters.');
        }
        const id = randomUUID();
        this.files.set(id, { name, content });
        this.log('Coordinator', `Saved ${name}.`);
        return { id, name };
      },
    };
    sessions.set(id, session);
    res.status(201).json({ id });
  });

  app.use('/api/sessions/:id', (req, res, next) => {
    req.session = sessions.get(req.params.id);
    if (!req.session) return res.sendStatus(404);
    next();
  });
  app.get('/google/callback', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { state, code } = req.query;
    const session = [...sessions.values()].find(item => item.oauth?.state === state && item.oauth?.expires > Date.now());
    if (!session) return res.status(400).send('Connection request expired. Start again from Agent Studio.');
    const { verifier } = session.oauth;
    session.oauth = null;
    const exchange = randomUUID();
    session.googleExchange = exchange;
    try {
      if (typeof code !== 'string') throw new Error();
      const credentials = await connectors.completeGoogle(code, verifier);
      if (session.googleExchange !== exchange) throw new Error();
      session.google = credentials;
      session.googleExchange = null;
      res.redirect('/?google=connected');
    } catch {
      res.redirect('/?google=failed');
    }
  });
  app.post('/api/sessions/:id/google', (req, res) => {
    if (req.body?.disconnect === true) {
      req.session.google = null;
      req.session.googleExchange = null;
      req.session.oauth = null;
      return res.sendStatus(204);
    }
    const oauth = connectors.beginGoogle();
    req.session.oauth = oauth;
    req.session.googleExchange = null;
    return res.json({ url: oauth.url });
  });
  app.post('/api/sessions/:id/sheet', async (req, res) => {
    if (!req.session.google) return res.status(409).json({ error: 'Connect Google Sheets first.' });
    try {
      const { id, range } = req.body || {};
      const rows = await connectors.readSheet(req.session, id, range);
      res.json(req.session.save('sheet-import.csv', toCsv(rows)));
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });
  app.post('/api/sessions/:id/handoff', async (req, res) => {
    try {
      const { channel, recipient, message } = req.body || {};
      res.json(await createHandoff(channel, recipient, message));
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });
  app.post('/api/sessions/:id/leads', (req, res) => {
    const { queries, demo } = req.body || {};
    const session = req.session;
    if (session.running) return res.status(409).json({ error: 'A run is already active.' });
    session.running = true;
    session.log('You', demo === true ? 'Run the sample lead search.' : 'Find lead candidates.', 'user');
    res.sendStatus(202);
    void (async () => {
      try {
        const { leads, file, failures } = await connectors.findLeads(queries, session, demo === true);
        const note = failures.length ? ` ${failures.length} search workers failed.` : '';
        session.log('Coordinator', `Saved ${leads.length} unique ${demo === true ? 'sample' : 'unverified'} candidates to ${file.name}.${note}`, 'answer');
      } catch (error) {
        session.log('Coordinator', error.message, 'error');
      } finally {
        session.running = false;
      }
    })();
  });
  app.get('/api/sessions/:id', (req, res) => {
    const { events, files, pending, running, browser } = req.session;
    res.json({
      connectors: connectors.availability(req.session),
      events, running, pending: pending && { id: pending.id, action: pending.action },
      files: [...files].map(([id, { name }]) => ({ id, name })),
      browser: browser.page?.url() || null,
    });
  });
  app.get('/api/sessions/:id/screen', async (req, res) => {
    const browser = req.session.browser;
    if (browser.capturing) return res.sendStatus(429);
    browser.capturing = true;
    try {
      const image = await browser.screenshot();
      if (!image) return res.sendStatus(404);
      res.type('jpeg').send(image);
    } catch {
      res.sendStatus(409);
    } finally {
      browser.capturing = false;
    }
  });
  app.get('/api/sessions/:id/files/:file', (req, res) => {
    const file = req.session.files.get(req.params.file);
    if (!file) return res.sendStatus(404);
    res.attachment(file.name).type('text/plain').send(file.content);
  });
  app.post('/api/sessions/:id/approval', (req, res) => {
    const { id, allow } = req.body || {};
    if (typeof allow !== 'boolean') return res.sendStatus(400);
    if (!req.session.pending || req.session.pending.id !== id) return res.sendStatus(409);
    req.session.finishApproval(allow);
    res.sendStatus(204);
  });
  app.post('/api/sessions/:id/run', (req, res) => {
    const { prompt, demo } = req.body || {};
    const session = req.session;
    if (session.running) return res.status(409).json({ error: 'A run is already active.' });
    if (!demo && (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12000)) {
      return res.status(400).json({ error: 'Enter a task of up to 12,000 characters.' });
    }
    if (!demo && !model) return res.status(503).json({ error: 'Configure OpenAI or a local Ollama model for AI runs, or try the browser demo.' });
    session.running = true;
    session.browserDenied = false;
    session.log('You', demo ? 'Run the browser approval demo.' : prompt, 'user');
    session.log('Coordinator', demo ? 'Starting browser demo.' : 'Working on your task.');
    res.sendStatus(202);
    void (async () => {
      try {
        const answer = demo
          ? await runDemo(session, demoUrl)
          : await runAgent(session, prompt, model, [...origins]);
        session.log('Coordinator', answer, 'answer');
      } catch (error) {
        session.log('Coordinator', error.message, 'error');
      } finally {
        session.running = false;
      }
    })();
  });
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ error: error.status === 400 ? 'Invalid JSON request.' : 'Request failed.' });
  });
  app.closeSessions = async () => {
    await Promise.allSettled([...sessions.values()].map(session => {
      session.finishApproval(false);
      return session.browser.close();
    }));
    sessions.clear();
    closeReceptionist();
  };
  return app;
}

async function runDemo(session, url) {
  await execute('open_page', { url }, session);
  const fill = await execute('browser_action', {
    action: 'fill', selector: '#message', text: 'Hello! This is a draft from Agent Studio.',
  }, session);
  if (fill.denied) return 'Drafting stopped after you declined the browser action.';
  const click = await execute('browser_action', { action: 'click', selector: '#submit', text: '' }, session);
  if (click.denied) return 'The demo form was left as a draft.';
  if (!click.snapshot.includes('Demo submission received')) throw new Error('The demo did not confirm submission.');
  session.save('demo-receipt.txt', 'The local demo form confirmed your approved submission.');
  return 'The local demo form accepted your submission. The receipt is in Deliverables.';
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8787);
  const model = modelFromEnvironment();
  const host = process.env.AGENT_STUDIO_HOST || '127.0.0.1';
  const directory = path.join(__dirname, 'data');
  require('node:fs').mkdirSync(directory, { recursive: true, mode: 0o700 });
  const receptionistDatabase = process.env.RECEPTIONIST_DATABASE || path.join(directory, 'receptionist.sqlite');
  buildApp({
    model, port, receptionistDatabase,
    receptionistLogin: !['127.0.0.1', '::1', 'localhost'].includes(host),
    receptionistPassword: process.env.RECEPTIONIST_PASSWORD,
  }).listen(port, host, () => {
    console.log(`Agent Studio listening on ${host}:${port}`);
  });
}

module.exports = { buildApp };
