const $ = id => document.getElementById(id);
let inquiries = [];
const statuses = ['New', 'Following up', 'Resolved'];
const fields = ['name', 'contact', 'channel', 'category', 'priority', 'message'];
const today = new Date();
$('day').value = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');

async function request(path, payload) {
  const response = await fetch(path, payload === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Agent-Studio': '1' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || `Request failed (${response.status}).`);
  }
  return response.json();
}

function element(tag, text, className) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function drawInbox() {
  const status = $('filter').value;
  const filtered = inquiries.filter(item => status === 'All' || item.status === status);
  $('inquiries').replaceChildren(...(filtered.length ? filtered.map(item => {
    const card = element('article', '', 'inquiry');
    const meta = element('div', `${item.channel} · ${item.category} · ${item.priority} priority`, 'meta');
    const statusSelect = element('select');
    statusSelect.setAttribute('aria-label', `Status for ${item.name}`);
    for (const status of statuses) statusSelect.append(new Option(status, status, false, item.status === status));
    statusSelect.onchange = async () => {
      statusSelect.disabled = true;
      try {
        await request(`/api/receptionist/${item.id}/status`, { status: statusSelect.value });
        await refresh();
      } catch (error) {
        statusSelect.value = item.status;
        statusSelect.disabled = false;
        $('desk-notice').textContent = error.message;
      }
    };
    const details = element('details');
    details.append(element('summary', 'Original inquiry'), element('p', item.message));
    card.append(element('h3', item.name), meta, element('p', item.summary), element('p', item.next_step, 'meta'));
    if (item.contact) card.append(element('p', item.contact, 'meta'));
    card.append(details, statusSelect);
    return card;
  }) : [element('p', 'No inquiries in this view.', 'empty')]));
}

let reportRequest = 0;
async function report() {
  const current = ++reportRequest;
  const day = $('day').value;
  if (!day) return;
  const start = new Date(`${day}T00:00:00`);
  const end = new Date(start);
  end.setDate(start.getDate() + 1);
  const params = new URLSearchParams({ from: start.toISOString(), to: end.toISOString() });
  const url = `/api/receptionist/report?${params}`;
  const data = await request(url);
  if (current !== reportRequest) return;
  for (const key of ['received', 'resolved', 'highPriorityOpen', 'backlog']) $(key).textContent = data[key];
  $('categories').textContent = Object.entries(data.categories).map(([key, count]) => `${key} ${count}`).join('  ·  ');
  $('download').href = url + '&format=csv';
}

async function refresh() {
  const state = await request('/api/receptionist');
  inquiries = state.inquiries;
  $('ai').disabled = !state.ai;
  $('ai-status').textContent = state.ai ? 'AI triage available' : 'Manual intake';
  drawInbox();
  await report();
}

$('filter').onchange = drawInbox;
$('day').onchange = () => report().catch(error => { $('desk-notice').textContent = error.message; });
$('intake').onsubmit = async event => {
  event.preventDefault();
  $('save').disabled = true;
  const payload = Object.fromEntries(fields.map(field => [field, $(field).value]));
  payload.ai = $('ai').checked;
  try {
    const result = await request('/api/receptionist', payload);
    $('intake').reset();
    $('desk-notice').textContent = result.usedAI ? 'Inquiry saved and triaged.' : 'Inquiry saved with the selected routing.';
    await refresh();
  } catch (error) {
    $('desk-notice').textContent = error.message;
  } finally {
    $('save').disabled = false;
  }
};
refresh().catch(error => { $('desk-notice').textContent = error.message; });
