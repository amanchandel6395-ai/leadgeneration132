# Agent Studio

Agent Studio is a single-user AI workspace. The coordinator uses model tool calls to delegate work to Researcher, Writer and Reviewer, open approved sites in Chromium, pause for user approval before filling or clicking, and save downloadable CSV, Markdown and text files. Agents use a separate browser context from the user's Chrome session. Chat and files are kept in memory during the server session.

## Run locally

Install Node.js 24 and npm. From this directory:

```bash
npm ci
npx playwright install chromium
npm start
```

If Chromium is already available at `/usr/bin/chromium` or specified by `CHROMIUM_PATH`, the Playwright browser download is optional. Open http://127.0.0.1:8787 in a browser on the same machine. Select **Run browser demo** to try opening, drafting and submitting a local test form. Fill and submit each require approval. The successful run produces a downloadable receipt.

## Enable AI tasks

Set `OPENAI_API_KEY` securely in the server environment and restart. The default model is `gpt-4.1-mini`. Set `OPENAI_MODEL` to a compatible model with Chat Completions tool calling. On a managed network, allow HTTPS to `api.openai.com` and set `NODE_USE_ENV_PROXY=1` if outbound connections need the environment proxy.

For browser tasks outside the local demo, set `AGENT_BROWSER_ORIGINS` to a comma-separated list of exact authorized HTTPS origins, for example `https://your-staging.example`. Only configure sites you are authorized to automate. The first version supports browser-based tasks on those sites. WhatsApp and Gmail sign-in, native desktop control, and bulk form submission are outside the current feature set.

The server binds to loopback by default. For a private, authenticated Cloud HTTP preview, configure preview port 8787 and start with `AGENT_STUDIO_HOST=0.0.0.0 npm start`. The app itself has no shared-user authentication.

## Verify

Run `npm test`. The coordinator test uses a test model to verify parallel worker calls and file creation. The browser test runs real Chromium and verifies the preview, denial, approval, submission and receipt download.

## Connectors and phone handoff

Open **Connectors & tools** in the sidebar.

- **Lead discovery** runs up to four Brave Search queries concurrently. It deduplicates website domains and produces a CSV of unverified public business candidates, their source queries, and snippets. Set `BRAVE_SEARCH_API_KEY` on the server, and allow `api.search.brave.com` in managed egress settings. **Try sample data** exercises the workflow with labeled examples and no external account.
- **Google Sheets** supports read-only imports through Google sign-in. Create a Google OAuth Web application, enable the Sheets API, and register `http://127.0.0.1:8787/google/callback` as an authorized redirect URI. Use the exact host and port when opening Agent Studio. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the server, and make sure the signed-in browser can open `accounts.google.com` and the server can reach `oauth2.googleapis.com` and `sheets.googleapis.com`. After the administrator configures OAuth, users can select **Connect Google** to authorize their session. Tokens stay in server memory. Disconnect removes the local session's access.
- **Phone handoff** makes a QR code for a WhatsApp draft, SMS draft, or phone dialer. Scan it with the phone and confirm the action there. The phone itself controls sending, dialing, and screen interaction.

The coordinator can also use `research_pages` to read up to four authorized pages concurrently in independent Chromium sessions. Individual page failures are returned alongside successful evidence.

## Reception desk and founder reports

Open **Reception desk** from the sidebar. Log an inquiry from any supported channel, optionally use model-assisted triage, and change its status as you follow up. The founder report shows inquiries received on the selected local day, their current resolution status, high-priority work, and the current backlog. Export the report as a CSV. Contact details are omitted from the CSV.

Reception records persist in `data/receptionist.sqlite` by default. Set `RECEPTIONIST_DATABASE` to a path on a persistent, backed-up volume in a deployment. For access outside localhost, use HTTPS and set `RECEPTIONIST_PASSWORD` to a strong unique password. Sign in as `owner`. The desk uses a single owner account. It currently captures calls and messages through operator entry and does not connect to a phone carrier, shared mailbox, or calendar.

### Windows local access

Extract the ZIP, install Node.js 24 LTS, and double-click `Start-Agent-Studio.cmd`. When it prints that the server is listening, open http://127.0.0.1:8787/ on that PC. Keep the launcher window open.

### Local AI without an OpenAI key

On the same machine, install Ollama, start it, and download a model that supports tool calls. Set `OLLAMA_MODEL` to the installed model's exact name before starting Agent Studio. The app uses Ollama on loopback port 11434. Model quality and tool support depend on the installed model.
