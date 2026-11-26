const { createHash, randomBytes } = require('node:crypto');

const sample = [
  ['Northstar Studio', 'https://northstar.example/', 'Example independent design studio'],
  ['Paper Fern Digital', 'https://paperfern.example/', 'Example web design agency'],
  ['Switchback Creative', 'https://switchback.example/', 'Example branding consultancy'],
].map(([title, url, description]) => ({ title, url, description }));
const scope = 'https://www.googleapis.com/auth/spreadsheets.readonly';

async function json(fetcher, url, options) {
  const response = await fetcher(url, { ...options, signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) throw new Error(`Connector returned HTTP ${response.status}.`);
  return response.json();
}

function createConnectors({ env = process.env, fetcher = fetch, port } = {}) {
  const googleReady = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  const redirect = `http://127.0.0.1:${port}/google/callback`;
  const tokenUrl = 'https://oauth2.googleapis.com/token';

  async function token(fields) {
    return json(fetcher, tokenUrl, {
      method: 'POST',
      body: new URLSearchParams({
        ...fields, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      }),
    });
  }

  return {
    availability(session) {
      return { search: Boolean(env.BRAVE_SEARCH_API_KEY), googleReady, sheets: Boolean(session.google) };
    },
    beginGoogle() {
      if (!googleReady) throw new Error('Configure the Google OAuth client first.');
      const state = randomBytes(24).toString('base64url');
      const verifier = randomBytes(32).toString('base64url');
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: 'code',
        scope, state, access_type: 'offline', prompt: 'consent', code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      return { state, verifier, url: url.href, expires: Date.now() + 300000 };
    },
    async completeGoogle(code, verifier) {
      const result = await token({ code, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code' });
      if (!result.access_token) throw new Error('Google returned no access token.');
      return result;
    },
    async readSheet(session, id, range) {
      if (!/^[a-zA-Z0-9_-]{10,160}$/.test(id) || typeof range !== 'string' || range.length > 150) {
        throw new Error('Provide a Google spreadsheet ID and a bounded range, e.g. Sheet1!A1:F50.');
      }
      const match = range.match(/^(?:(?:[^!]+)!)?([A-Z]{1,3})([1-9]\d{0,6}):([A-Z]{1,3})([1-9]\d{0,6})$/i);
      const column = value => [...value.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);
      if (!match || Number(match[4]) < Number(match[2]) || Number(match[4]) - Number(match[2]) >= 100 ||
          column(match[3]) < column(match[1]) || column(match[3]) - column(match[1]) >= 20) {
        throw new Error('Use an explicit range of up to 100 rows and 20 columns.');
      }
      const google = session.google;
      if (!google) throw new Error('Connect Google Sheets first.');
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(range)}`;
      const read = key => json(fetcher, url, { headers: { Authorization: `Bearer ${key}` } });
      try {
        const result = await read(google.access_token);
        return result.values || [];
      } catch (error) {
        if (!google.refresh_token || !error.message.includes('HTTP 401')) throw error;
        const refreshed = await token({ refresh_token: google.refresh_token, grant_type: 'refresh_token' });
        if (session.google !== google) throw new Error('Google Sheets was disconnected.');
        session.google = { ...google, ...refreshed };
        return (await read(refreshed.access_token)).values || [];
      }
    },
    async findLeads(queries, session, demo = false) {
      if (!Array.isArray(queries) || !queries.length || queries.length > 4 ||
          queries.some(query => typeof query !== 'string' || !query.trim() || query.length > 200)) {
        throw new Error('Provide one to four search queries of up to 200 characters.');
      }
      if (!demo && !env.BRAVE_SEARCH_API_KEY) throw new Error('Configure BRAVE_SEARCH_API_KEY to run live lead searches.');
      const results = await Promise.allSettled(queries.map(async (query, index) => {
        const worker = `Search worker ${index + 1}`;
        session.log(worker, `Searching for ${query}`);
        try {
          let records = sample.slice(index).concat(sample.slice(0, index));
          if (!demo) {
            const url = new URL('https://api.search.brave.com/res/v1/web/search');
            url.search = new URLSearchParams({ q: query, count: '10' });
            records = (await json(fetcher, url, {
              headers: { 'X-Subscription-Token': env.BRAVE_SEARCH_API_KEY },
            })).web?.results || [];
          }
          session.log(worker, `Found ${records.length} candidates.`);
          return records.slice(0, 10).map(record => ({
            title: String(record.title || '').slice(0, 200),
            url: String(record.url || '').slice(0, 500),
            description: String(record.description || '').slice(0, 400),
            query,
            source: demo ? 'Example data' : 'Brave Search',
          }));
        } catch (error) {
          session.log(worker, error.message, 'error');
          throw error;
        }
      }));
      const failures = results.filter(result => result.status === 'rejected').map(result => result.reason.message);
      if (failures.length === queries.length) throw new Error(failures[0]);
      const leads = new Map();
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        for (const record of result.value) {
          try {
            const url = new URL(record.url);
            if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
            const domain = url.hostname.replace(/^www\./, '');
            if (!leads.has(domain)) leads.set(domain, { ...record, domain });
          } catch {
            // Search results can contain malformed or non-web destinations.
          }
        }
      }
      const rows = [...leads.values()];
      const csv = toCsv([
        ['Business candidate', 'Website', 'Domain', 'Search snippet', 'Query', 'Source'],
        ...rows.map(record => [record.title, record.url, record.domain, record.description, record.query, record.source]),
      ]);
      const file = session.save(demo ? 'example-leads.csv' : 'lead-candidates.csv', csv);
      return { file, leads: rows, failures };
    },
  };
}

function toCsv(rows) {
  return rows.map(row => row.map(value => {
    const text = String(value ?? '');
    const safe = /^(?:\s*[=+@-]|[\t\r\n])/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');
}

module.exports = { createConnectors, toCsv };
