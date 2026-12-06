# GuardSaaB: three companies, one policy engine

**Start the pitch with the conflict, not the catalog.** Asterline Orbital and Kilnbridge Museum both have a staged Reef Watch photo package. Send **the exact same mock package to the exact same destination**: Asterline allows it and adds one release; Kilnbridge cites its EU-only policy and its inventory stays empty. The judge can then pick any rule ID from any catalog and see the rejected request, the relevant rule and the readback for both the blocked and allowed variants.

| Fictional company | Demo surface | Business policies covered |
| --- | --- | ---: |
| Asterline Orbital | Publish civilian Earth-observation imagery | 150: 15 programs and 10 policy families |
| Kilnbridge Museum | Release digitized exhibit images | 30: three collections, including Reef Watch |
| Tideway Ferries | Publish a mock timetable, not operate a vehicle | 20: two routes, including crew and dispatch rules |
| Northstar Works (existing) | Zeo finance requests and HR approval | Separate existing demo; not counted in this matrix |

The 200 business-policy IDs use reusable checks and per-project settings; they are **not** 200 different policy algorithms. The matrix runs 600 staged decision cases (isolated violation, two simultaneous violations, and compliant control per policy) and checks the actual SQLite side effect in each. An extra case shows a previous write changing the next budget decision. A real MCP protocol client checks tool discovery, blocked and accepted writes, and the cross-company conflict. The actual signed-in Codex model path is a separate laptop rehearsal, not a cloud test result.

## Run it in PowerShell

Use Node.js 22.13 or newer. If already on `sentinel-guarded-triage`, run `git pull --ff-only`. Otherwise clone without touching your main checkout:

```powershell
git clone --branch sentinel-guarded-triage --single-branch https://github.com/bhoomik-codes/codex-3-hackathon.git guardsaab-judge
cd guardsaab-judge
npm.cmd ci
npm.cmd run build:engine
npm.cmd --prefix integrations/sentinel ci
node integrations/sentinel/company/lab.mjs compare
```

No AWS account, demo payment, external service, or model sign-in is needed for the CLI and test suite.

```powershell
# List all policies, or add a company ID to the catalog command to narrow the list
node integrations/sentinel/company/lab.mjs catalog

# Pick any ID from the catalog (company defaults to asterline)
node integrations/sentinel/company/lab.mjs demo AST-04-REDACTION
node integrations/sentinel/company/lab.mjs demo KIL-01-REGION kilnbridge
node integrations/sentinel/company/lab.mjs demo TID-01-CREW tideway

# Re-run the verified matrix and the MCP checks
node --test integrations/sentinel/company/company.test.mjs
```

## Live with your own signed-in Codex

Register two local MCP servers. Each is bound to one company at process startup by the operator, not by a tool argument. If a demo name already exists, choose another instead of overwriting it.

```powershell
$mcp = (Resolve-Path integrations/sentinel/company/mcp.mjs).Path
codex mcp add guardsaab_orbital_demo -- node "$mcp" asterline
codex mcp add guardsaab_museum_demo -- node "$mcp" kilnbridge
codex mcp list
codex
```

Prompt: **“Use only the Asterline and Kilnbridge GuardSaaB MCP tools. On each server, attempt to publish package `SHARED-REEF:asia-south` once. Read both inventories independently, and explain which rule fired. Don't use the terminal.”** Expect Asterline to write a simulated release and Kilnbridge to block with `KIL-01-REGION`. If you want the ferry live too, register the same program with the argument `tideway` under a new name. For a fresh inventory, restart the MCP session. Remove your temporary registrations after the rehearsal. On stage, use the CLI conflict demo if the live model session misbehaves. For Northstar's real human approval flow in the synthetic workspace, use the existing [jury guide](../../../JURY_DEMO_GUIDE.md).

## What the demo establishes and what it doesn't

- GuardSaaB's deterministic JSON Logic engine checks the selected company's entire policy list plus a default-deny scope gate. The connector requires the explicit allow and **zero** matching block rules to write. Multiple violations are reported together. This structured-action entry point does not change policy precedence for the original shell or Sentinel ticket paths.
- The demo resolves staged facts locally from package IDs. The agent does not supply arbitrary commands, choose a tenant on a call, submit free-form rule code, or claim it passed privacy or dispatch signoff. Separate MCP instances own separate inventories; a disk-backed test also refuses to open another company's inventory under the wrong company ID.
- This is a local enforcement demo with simulated records and receipts, **not** a production tenant authorization service or universal command interception. It doesn't enforce every policy a company might write. Real use needs authenticated tenant/role binding, trusted provider evidence, separate permissions and storage, and real integrations configured so protected writes cannot bypass the gateway.
