# GuardSaaB + Sentinel: cloud results and laptop handoff

**Bhoomik, tomorrow:** Run the 2-minute terminal demo first. Then use your signed-in Codex CLI for one read-only investigation and one ticket **proposal**. You, not Codex, review and approve the ticket in a separate terminal. Do not connect production accounts or point anything at live logs.

**Repository:** `bhoomik-codes/codex-3-hackathon` · **Branch:** `sentinel-guarded-triage`. Main was not used for the changes.

## What shipped on this branch

- **One investigation, SYN-104.** Begin with a synthetic identity alert, read the identity and endpoint evidence, then reconsider the initial account-misuse hypothesis because both sessions map to the same managed device. The next lookup checks a synthetic VPN change record. The case ends at low severity, not with a fabricated claim that misuse was ruled out. Evidence is tagged with IDs, times, and sources.
- **A scoped registry and real MCP tools.** The local registry reports the available tools, their roles, the GuardSaaB gateway's current reachability, and the last observed MCP initialization. The agent can read the case, advance the evidence workflow, propose a fixed sandbox ticket, and read the result. It can't approve or execute. There is no production fleet discovery.
- **One exact approval, one write.** Agent, reviewer, and connector use distinct local credentials. A review binds the case, workspace, requester, named connector and exact ticket fields. The approval expires after 60 seconds, is consumed transactionally, and cannot create a second ticket. GuardSaaB can independently refuse execution even if a reviewer approved it. The connector reads the stored ticket back before reporting success.
- **Evidence for the judge.** A signed Ed25519 checkpoint covers the append-only hash chain. The audit records the replan, approval, guard decision, ticket creation, and readback. Export the checkpoint and pin the public key independently if relying on it. This does not protect against someone who controls the host, its signer, and all copies of the checkpoints. No external checkpoint storage was deployed.

## What the cloud verified

Tests ran on Node.js 24 in a disposable cloud checkout. The `sentinel` suite reported **10 passing test entries** (including its parent test). The original MCP proof reported **11 passing test entries**. Both interactive demo branches were also run with terminal input.

| Check | What happened |
| --- | --- |
| Underlying action before approval | GuardSaaB logged BLOCK; direct SQLite query counted zero tickets. |
| Wrong role, mismatched action, expired or rejected approval | Execution denied; zero tickets. |
| Valid approval used concurrently twice | Exactly one write; separate readback matched the ticket returned by execution. |
| GuardSaaB OFFLINE or explicit BLOCK after human approval | Zero tickets. Human approval did not bypass the gate. |
| Service restart and approval replay | The original ticket remained, and no second ticket was created. |
| Evidence and audit | Endpoint evidence triggered the next check; signed audit verified; tampered and truncated copies failed verification. |
| Live third-party model/agent | MCP stdio was tested with a real protocol client. The cloud's nested Codex session could not initialize, so the live model-driven Codex handoff is still yours to run. Claude and hosted ChatGPT were not connected. |

The built-in re-planning path is a deterministic, explainable synthetic workflow. Do not pitch it as autonomous reasoning by a live model until the Codex rehearsal succeeds. The ticket is a local database record, not a SIEM, Jira ticket, alert to another person, or real containment action.

## 1. On your Windows laptop: run the quick demo

Install Node.js **22.13 or newer** (Node 24 was used in the cloud). In PowerShell, clone into a new folder so you don't disturb an existing checkout:

```powershell
git clone --branch sentinel-guarded-triage --single-branch https://github.com/bhoomik-codes/codex-3-hackathon.git guardsaab-sentinel-demo
cd guardsaab-sentinel-demo
npm ci
npm run build:engine
npm --prefix integrations/sentinel ci
npm --prefix integrations/sentinel test
node integrations/sentinel/lab.mjs demo
```

When the demo asks, type **APPROVE**. Look for **BEFORE APPROVAL: … no sandbox ticket**, **verified one ticket**, and **replay blocked**. Run the last command again and type **REJECT** to show the clean denial. These are independent scratch runs. No Docker, paid APIs, or real credentials are required for the integration tests or the terminal demo. If PowerShell blocks `npm.ps1`, use `npm.cmd` in those commands.

## 2. Connect a real Codex session

You need a working Codex CLI and your own authorized sign-in. Don't share a password, API key, or generated local operator file in chat.

1. In PowerShell window A, from the branch checkout, run `node integrations/sentinel/lab.mjs serve`. Keep it open. Copy the two MCP argument paths and the separate reviewer file path it prints.
2. In PowerShell window B, register the **agent-only** config path. Replace both placeholders with the full indicated paths:
   ```powershell
   codex mcp add guardsaab_sentinel_demo -- node "C:\full\path\to\integrations\sentinel\mcp.mjs" "C:\full\path\to\agent-only.json"
   codex mcp list
   codex
   ```
   If that name already exists, choose an unused name rather than replacing an existing integration.
3. Give Codex this prompt: **“Use only the GuardSaaB Sentinel MCP tools for SYN-104. Read the case, follow the evidence checks, explain what changed your plan, and propose one sandbox review ticket. Do not execute it or use shell tools. Tell me which source changed your conclusion.”** Check that it cites `EP-01` and then checks `CH-01`. It should produce a proposal, not a ticket.
4. In another PowerShell window at the repo root, read the proposal with the printed **reviewer** file:
   ```powershell
   $operator = "C:\full\path\to\operator-local.json"
   node integrations/sentinel/lab.mjs status "$operator"
   ```
   Inspect the exact action. The `ticket` field should be `null`. Copy the proposal's `id` and full `binding`. Approve **only** the intended sandbox ticket, then execute within 60 seconds:
   ```powershell
   node integrations/sentinel/lab.mjs approve "$operator" "<id>" "<binding>"
   node integrations/sentinel/lab.mjs execute "$operator"
   node integrations/sentinel/lab.mjs status "$operator"
   ```
   A second `execute` must not create a second ticket. If the approval expires, stop window A and start a fresh demonstration rather than altering the audit or clock. Use `reject` instead of `approve` to demonstrate an independent negative path.
5. Optional: export technical evidence with `node integrations/sentinel/lab.mjs export "$operator" "$PWD\sentinel-audit.json"`. Keep the exported checkpoint outside the engine host and pin its public key before any later audit; the verifier is `integrations/sentinel/verify-checkpoint.mjs`. The JSON has synthetic details. Never commit operator/agent config, local database, audit state, or the private key.
6. When done, stop the local server and remove only the temporary registration you created: `codex mcp remove guardsaab_sentinel_demo`. If Codex can't connect, use the verified terminal demo and say clearly that the model-host integration wasn't verified on the laptop.

## What you should decide, not the agent

- **Who's the first buyer/user?** I would choose a junior SOC analyst who needs an evidence trail and a reliable escalation path.
- **What can it do without permission?** For the pitch: read synthetic/authorized evidence and propose actions only; no containment without a separate approval.
- **What do you say if challenged?** “Sentinel changed the next evidence lookup when the first interpretation stopped fitting. GuardSaaB refused the action before approval and the sandbox connector verified exactly one ticket after approval.” Show the evidence and receipt, not only the UI.

## Beyond the hackathon

Make a read-only pilot first. Before handling real logs, replace local token files with managed identities, add per-tenant isolation and authorization tests, put audit checkpoints in independently controlled storage, formalize retention/restore, and verify one real connector under human supervision. Benchmark time to correct conclusion, evidence coverage, false blocks, and unauthorized side effects. Do not expose the current loopback engine to the internet.
