const $ = id => document.getElementById(id);
let session = localStorage.getItem('studio-session');
let model = false;
let lastEvents = '';
let lastPending;
let frameUrl;
let refreshing = false;

async function request(path, data) {
  const response = await fetch(path, data === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Agent-Studio': '1' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error.error || `Request failed (${response.status}).`), { status: response.status });
  }
  return response.headers.get('Content-Type')?.includes('application/json') ? response.json() : response;
}

const base = () => `/api/sessions/${session}`;
function error(message = '') {
  $('error').textContent = message;
  $('error').hidden = !message;
}
function element(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}
async function newSession() {
  const created = await request('/api/sessions', {});
  session = created.id;
  localStorage.setItem('studio-session', session);
  $('prompt').value = '';
  lastEvents = '';
  $('phone-result').hidden = true;
  $('phone-form').reset();
  $('sheet-form').reset();
  if (frameUrl) URL.revokeObjectURL(frameUrl);
  frameUrl = undefined;
  $('screen').removeAttribute('src');
  error();
}
function render(view) {
  showConnectors(view.connectors, view.running);
  $('welcome').hidden = view.events.length > 0;
  $('state').textContent = view.pending ? 'Awaiting approval' : view.running ? 'Running' : 'Ready';
  $('send').disabled = view.running || !model;
  $('demo').disabled = view.running;
  const key = JSON.stringify(view.events);
  if (key !== lastEvents) {
    lastEvents = key;
    $('events').replaceChildren(...view.events.map(event => {
      const entry = element('article', undefined, `event ${event.kind}`);
      entry.append(element('strong', event.actor), element('p', event.text));
      return entry;
    }));
    $('conversation').scrollTop = $('conversation').scrollHeight;
  }
  if (lastPending !== view.pending?.id) {
    lastPending = view.pending?.id;
    const box = $('approval');
    box.hidden = !view.pending;
    box.replaceChildren();
    if (view.pending) {
      const { id, action } = view.pending;
      const details = element('p', `${action.action} · ${action.selector}\n${action.url}`);
      const group = element('div', undefined, 'decision');
      for (const allow of [true, false]) {
        const button = element('button', allow ? 'Allow action' : 'Deny', allow ? 'allow' : '');
        button.onclick = () => perform(async () => {
          group.querySelectorAll('button').forEach(item => { item.disabled = true; });
          try {
            await request(`${base()}/approval`, { id, allow });
          } finally {
            group.querySelectorAll('button').forEach(item => { item.disabled = false; });
          }
        });
        group.append(button);
      }
      box.append(element('strong', 'Approve browser action'), details);
      if (action.label) box.append(element('p', action.label));
      if (action.action === 'fill') box.append(element('p', action.text));
      box.append(group);
    }
  }
  $('location').textContent = view.browser || 'No page open';
  $('screen').hidden = !view.browser;
  $('no-screen').hidden = Boolean(view.browser);
  if (!view.browser && frameUrl) {
    URL.revokeObjectURL(frameUrl);
    frameUrl = undefined;
    $('screen').removeAttribute('src');
  }
  $('files').replaceChildren(...(view.files.length ? view.files.map(file => {
    const link = element('a', file.name);
    link.href = `${base()}/files/${file.id}`;
    link.download = file.name;
    return link;
  }) : ['Files from this workspace will appear here.']));
}
async function refresh() {
  if (refreshing || !session) return;
  refreshing = true;
  const current = session;
  try {
    const view = await request(base());
    if (current !== session) return;
    render(view);
    if (view.browser && view.browser !== 'about:blank') {
      const response = await fetch(`${base()}/screen`);
      if (response.ok) {
        const blob = await response.blob();
        if (current !== session) return;
        if (frameUrl) URL.revokeObjectURL(frameUrl);
        frameUrl = URL.createObjectURL(blob);
        $('screen').src = frameUrl;
      }
    }
  } catch (failure) {
    if (current !== session) return;
    if (failure.status === 404) await newSession().catch(cause => error(cause.message));
    else error(failure.message);
  } finally {
    refreshing = false;
  }
}
async function perform(action) {
  error();
  try {
    await action();
    await refresh();
  } catch (failure) {
    error(failure.message);
  }
}
$('new').onclick = () => perform(newSession);
$('demo').onclick = () => perform(() => request(`${base()}/run`, { demo: true }));
$('composer').onsubmit = event => {
  event.preventDefault();
  perform(async () => {
    const prompt = $('prompt').value.trim();
    if (!prompt) return;
    await request(`${base()}/run`, { prompt });
    $('prompt').value = '';
  });
};
perform(async () => {
  const status = await request('/api/status');
  model = status.model;
  $('model').textContent = model ? 'AI configured' : 'Demo mode';
  $('hint').textContent = model ? '' : 'Configure OpenAI or Ollama to enable AI tasks.';
  if (!session) await newSession();
});
setInterval(refresh, 1100);

function showConnectors(connectors, running) {
  $('search-state').textContent = connectors.search
    ? 'Brave Search configured.'
    : 'Add BRAVE_SEARCH_API_KEY on the server for live discovery.';
  $('live-leads').disabled = running || !connectors.search;
  $('sample-leads').disabled = running;
  $('sheets-state').textContent = connectors.sheets
    ? 'Connected. Import a range you can access.'
    : connectors.googleReady ? 'Sign in with Google to connect your sheets.' : 'Google OAuth setup is required.';
  $('connect-google').hidden = connectors.sheets;
  $('connect-google').disabled = !connectors.googleReady;
  $('disconnect-google').hidden = !connectors.sheets;
  $('sheet-form').hidden = !connectors.sheets;
}

async function toolAction(callback) {
  $('tool-message').textContent = '';
  try {
    await callback();
    await refresh();
  } catch (failure) {
    $('tool-message').textContent = failure.message;
  }
}
$('tools').onclick = () => $('toolbox').showModal();
$('connect-google').onclick = () => toolAction(async () => {
  const { url } = await request(`${base()}/google`, {});
  location.assign(url);
});
$('disconnect-google').onclick = () => toolAction(() => request(`${base()}/google`, { disconnect: true }));
$('sheet-form').onsubmit = event => {
  event.preventDefault();
  toolAction(async () => {
    await request(`${base()}/sheet`, { id: $('spreadsheet').value.trim(), range: $('sheet-range').value.trim() });
    $('tool-message').textContent = 'Saved sheet-import.csv in Deliverables.';
  });
};

async function leadRun(demo) {
  const queries = demo ? ['Example studios', 'Example agencies', 'Example consultancies']
    : $('lead-queries').value.split('\n').map(query => query.trim()).filter(Boolean);
  if (!queries.length || queries.length > 4 || queries.some(query => query.length > 200)) {
    throw new Error('Enter one to four queries, each up to 200 characters.');
  }
  await request(`${base()}/leads`, { queries, demo });
  $('toolbox').close();
}
$('leads-form').onsubmit = event => {
  event.preventDefault();
  toolAction(() => leadRun(false));
};
$('sample-leads').onclick = () => toolAction(() => leadRun(true));
$('phone-form').oninput = () => { $('phone-result').hidden = true; };
$('phone-form').onsubmit = event => {
  event.preventDefault();
  toolAction(async () => {
    const { image, url } = await request(`${base()}/handoff`, {
      channel: $('phone-channel').value, recipient: $('phone-number').value.trim(), message: $('phone-message').value,
    });
    $('phone-qr').src = image;
    $('phone-link').href = url;
    $('phone-result').hidden = false;
  });
};
const googleResult = new URLSearchParams(location.search).get('google');
if (googleResult) {
  history.replaceState(null, '', location.pathname);
  $('toolbox').showModal();
  $('tool-message').textContent = googleResult === 'connected' ? 'Google Sheets connected.' : 'Could not connect Google Sheets.';
}

document.querySelectorAll('[data-workflow]').forEach(button => {
  button.onclick = () => {
    $('prompt').value = button.dataset.workflow;
    $('prompt').focus();
  };
});
