# Villanova Personal Agent

Chat with Claude or ask for activities around Villanova. The app reads the Villanova demo calendar, searches current web listings through Anthropic, and checks candidate time slots against the personal calendar. Web options include an event source. Campus demo options are labeled fictional.

## Run all three projects

Use Node.js 24 or later. From the workspace root, run each command in its own PowerShell window.

```powershell
$env:PORT = '3174'
node villanova-events/server.js
```

```powershell
node personal-calendar/server.js
```

```powershell
node personal-agent/server.js
```

Open http://127.0.0.1:3177. The agent reads `ANTHROPIC_API_KEY` from the workspace `.env` server-side. It uses Claude Sonnet 5.5 by default. Override it with `ANTHROPIC_MODEL`, and use `AGENT_PORT`, `CAMPUS_CALENDAR_URL`, or `PERSONAL_CALENDAR_URL` if your ports differ. The Anthropic workspace must have web search enabled for live listings. [Anthropic web search documentation](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)

## Connection troubleshooting

If the agent reports a network policy error, run `Test-NetConnection api.anthropic.com -Port 443` in Windows PowerShell. If `TcpTestSucceeded` is false, the agent needs a network that allows outbound HTTPS to `api.anthropic.com`. If the check succeeds in PowerShell and the agent still reports a policy error, start the agent with `node personal-agent/server.js` from that workspace PowerShell window. Stop the previous agent process first, or set `$env:AGENT_PORT = '3178'` and open http://127.0.0.1:3178. The two calendar servers can stay running.

## Activity search and approval

Ask for an activity and include a date range or preferences. The page streams tool calls and observations as the server runs the Claude tool loop. It shows search and availability outcomes without exposing model reasoning or the titles of busy personal events.

Select **Approve and add** on a specific card to authorize the write. The server keeps the exact offered event for 30 minutes and accepts an approval only from the session that received the option. The personal calendar checks for an overlap again at the point of insertion. Repeating the same approval during that session returns the original result.

The app listens on loopback. Chat and offers are held in server memory. Approved events persist in the personal SQLite database.
