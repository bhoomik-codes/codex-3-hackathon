# GuardSaaB MCP enforcement proof

This is a real MCP server for testing GuardSaaB policy enforcement with a harmless operation. It writes a JSON receipt to a configured scratch file only after an explicit ALLOW from the local GuardSaaB engine. It does not expose shell access, arbitrary file access, or real security-response actions.

## Run the automated proof

Place this folder at `integrations/mcp-guard` in the GuardSaaB repository. From the repository root:

```sh
npm ci
npm run build:engine
npm --prefix integrations/mcp-guard ci
npm --prefix integrations/mcp-guard test
```

Tests start independent loopback services with temporary state. They test real MCP discovery and tool calls, allow, block, review approval, review rejection, review timeout, invalid input, the audit trail, authenticated HTTP and engine outage. They do not need an API key, model, or PostgreSQL.

## Connect a local agent

Run a separate instance of the engine with the example policy and a fresh local state directory. Never put this illustrative policy on an existing engine.

```sh
trial="$(mktemp -d)"
CB_ENGINE_PORT=19082 CB_APPROVAL_SURFACE=dashboard \
CB_RULES="$PWD/integrations/mcp-guard/policy.yaml" \
CB_STATE_DIR="$trial/engine" node dist/cli/index.js engine
```

Configure the MCP host to launch `node` with the absolute path to `integrations/mcp-guard/server.mjs`. Set two environment variables on that server entry:

- `GUARDSAAB_ENGINE_URL=http://127.0.0.1:19082`
- `GUARDSAAB_RECEIPT_FILE=/absolute/path/in/a-private-scratch-directory/receipts.jsonl`

For Codex the entry is `[mcp_servers.guardsaab_proof]` with `command`, `args` and `env`. Claude Code supports a local stdio MCP entry with the same process arguments and environment. Test with `record_blocked` and `record_allowed` using harmless labels. Confirm that only the allowed label appears in the receipt. Recent Codex cloud CLI configuration listed the server, but the cloud's nested session could not initialize, so no live Codex model/tool call was verified. Claude Code was not installed in the test environment.

Optional loopback Streamable HTTP: launch `node server.mjs --http` with the same environment and set `GUARDSAAB_MCP_TOKEN` to a randomly generated secret of at least 32 characters. The endpoint defaults to `http://127.0.0.1:8787/mcp` and requires `Authorization: Bearer <token>`. Port override: `GUARDSAAB_MCP_PORT`. It is deliberately loopback-only. Hosted ChatGPT cannot reach that endpoint. A ChatGPT integration would need an authenticated HTTPS deployment with explicit user/tenant permissions and a supported sign-in flow before any external connection is attempted.

## Boundary

Only this MCP server's tools are protected. Other tools, direct access to the target, and other agent clients are not intercepted automatically. The engine's current loopback trust is appropriate only for this isolated proof. Do not expose the engine or this example deployment directly to the internet. The production adapter should bind policy decisions to the authenticated caller and exact tool input, enforce one-time approvals, use bounded request lifetimes, and independently verify the outcome.
