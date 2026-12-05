# FQT Driver

Automated checks for the FreshCart Formal Qualification Test (`docs/FreshCart Formal Qualification Test (FQT) Plan v2.1.docx`, Part 2 (Section 6.2) and Appendix A). They play simulated customers (C-01 to C-05), guests (G-01 to G-03), and support staff (S-01) against the release deployed to the local kind cluster, check everything a browser can't, and record the evidence for the test log.

```
npm run fqt
```


## What the Driver Does

For each step in the plan's tables, the driver makes the request, checks the response against the step's expected result, and prints one line: **PASS**, or **FAIL** with the reason underneath.

- **API, DB, Ops, and Stub steps** run fully: wrong customers' IDs, forged tokens, internal routes, concurrent purchases, database checks with psql, configuration changes with `kubectl set env`, stopping services with `kubectl scale`, and reading the email and payment-stub evidence from the service logs.
- **GUI steps** run their server half: the driver sends the request the web client would send and checks the response (the plan's "log:" part of the expected result). What the screen shows is checked by the tester in the plan's customer journeys (Part 3).
- **Steps done by hand** (H-22, H-24) aren't in the driver; see [Done by Hand](#done-by-hand).

| Portion | File | Steps |
|---|---|---|
| A. Installation and startup | `portions/a-installation.test.ts` | A-1 to A-7 |
| B. Customers create accounts | `portions/b-accounts.test.ts` | B-1 to B-63 |
| C. Customers search for items | `portions/c-search.test.ts` | C-1 to C-32 |
| D. Customers fill carts | `portions/d-carts.test.ts` | D-1 to D-27 |
| E. Customers check out | `portions/e-checkout.test.ts` | E-1 to E-45 |
| F. Orders tracked and cancelled | `portions/f-orders.test.ts` | F-1 to F-25 |
| G. Security and data integrity | `portions/g-security.test.ts` | G-1 to G-41 |
| H. Performance and reliability | `portions/h-performance.test.ts` | H-1 to H-21, H-23 |

Portions run one at a time, in order, because each uses what the last left behind (B's customers, D's carts, E's orders). Each portion also runs on its own: if what it needs isn't there, it creates it.

## Before You Run It

1. **The system is deployed to kind**: `bash k8s/up.sh` (Git Bash on Windows). For a formal run, start from a fresh cluster so its secrets are newly generated: `bash k8s/down.sh && bash k8s/up.sh`. See [Known Findings](#known-findings) for why.
2. **`npm install`** at the repository root has been run.
3. **Tools on PATH**: `kubectl`, `docker`, `git`, and Node.js 24.
4. **Local ports 13001 to 13004 and 15432 are free.** The driver port-forwards each service to 13001 to 13004 to call its internal routes, and the database to 15432 for the migration check.

The full run takes about 12 minutes. Most of it is spent waiting on purpose: token lifetimes, lockout cool-downs, the circuit breaker's 30 seconds, payment timeouts, service restarts, and the load runs in portion H.

## Running It

| Command | What it runs |
|---|---|
| `npm run fqt` | Every portion, A to H, as one run |
| `npm run fqt -- portions/e-` | One portion (any part of the file name works) |
| `npm run fqt -- -t "E-40"` | Only steps whose name contains `E-40`. Steps within a portion build on each other (E-7 needs the cart E-1 to E-6 left), so use this for steps that stand alone or to re-check one fix. |
| `FQT_RUN_ID=<id> npm run fqt -- portions/f-` | Add a portion to an earlier run, reusing that run's customers, carts, and orders |
| `npm run fqt:prepare` | Turn on the run-wide settings ahead of time (see below), after putting back anything a stopped run left behind |
| `npm run fqt:restore` | Put the deployed defaults back, including anything a stopped run left behind |
| `npm run fqt:order-status -- <order number> <STATUS>` | Act as support staff and move one order to PROCESSING, SHIPPED, DELIVERED, or CANCELLED (the storefront has no staff screen). Used in Journey 6 of the FQT plan. |
| `npm run fqt:email-code -- <email>` | Print the newest email-verification code Auth "sent" to that address (no real email is sent; Auth logs it). Needs the test settings on (`npm run fqt:prepare`). Used in Journey 3 of the FQT plan, where the tester types the code into the profile page. |

Settings you can change with environment variables:

| Variable | Default | |
|---|---|---|
| `GATEWAY_URL` | `http://localhost:8081` | Where the Gateway is: it serves the storefront at `/` and the API under `/api` |
| `KUBE_CONTEXT`, `NAMESPACE` | `kind-ecommerce`, `ecommerce` | Which cluster |
| `FQT_RUN_ID` | the start time | Names the results folder |
| `FQT_LOAD_USERS`, `FQT_LOAD_SECONDS` | `10`, `20` | Portion H's load: simultaneous simulated shoppers, and seconds per load step. The plan fixes the release's nominal load at 10 and 20; change these only to experiment. |
| `FQT_KEEP_SETTINGS` | unset | Set to leave the run-wide settings on at the end |

### Settings the run changes

The driver applies its test settings at the start and puts the defaults back at the end:

- **Auth `NODE_ENV=development`**, so Auth's log shows the verification and reset tokens the driver reads to act as the customer clicking the emailed link.
- **Gateway `RATE_LIMIT_MAX=100000`**, so the driver's thousands of requests aren't throttled.

Portion G switches both back to the defaults for its own steps (G-24 needs the real rate limit). Portion H turns them on again to create its load-test customers. Each change restarts only that service. Steps that change other settings (token lifetimes in B, the session lifetime in E, a database URL in A) restore them when they finish, even if the step fails. Statement logging in the database is on from portion E to the end of G.

### If a run is stopped partway

A run stopped partway (Ctrl+C, a closed terminal, a laptop that slept) never gets to undo what its current step changed: a shortened lifetime, a stopped service, a forced-failure trigger in the database, statement logging, test products, a `kubectl port-forward` still holding a local port. Every run starts by putting all of that back to the deployed state (`lib/cleanup.ts`), and so do `npm run fqt:prepare` and `npm run fqt:restore`; on a clean deployment they find nothing to do. A run also restocks any sample product earlier runs have bought below half its starting stock, so repeated rehearsals without `bash k8s/reset-db.sh` don't run out.

In the FQT session the run comes before the customer journeys. It leaves its test customers and orders behind, and it has bought some of the real products, so the plan's Section 6.3 follows it with `bash k8s/reset-db.sh` (fresh data) and `npm run fqt:prepare` (test settings back on for the tester).

## Reading the Output

```
Portion A: Installation and Startup
  PASS  A-1  installation: every pod ready, secrets generated, migrations applied  1.2 s
  PASS  A-2  GET /health/services → all four services live and ready  18 ms
  ...
  FAIL  A-5  repository history → no private key, internal key, TLS key, or database password  3.5 s
        ↳ database password found in commits: expected '2060dabc…' to be ''
  ...
Summary
  265 passed   1 failed
```

- Each line is one step: the step ID from the plan, what the driver did, `→`, and the expected result.
- **FAIL** lines show the reason underneath: what was expected and what came back.
- The **Summary** repeats every failure at the end, so nothing scrolls away.

Everything else goes to `fqt/results/<run>/` (git-ignored):

| File | Contents |
|---|---|
| `evidence.jsonl` | One JSON line per request and response, configuration change, and note, each tagged with its step. Passwords are redacted. This is the step-level evidence for the test log. |
| `junit.xml` | Every step and its verdict; used to fill in the plan's Appendix A |
| `state.json` | The customers, guests, products, and orders the run created, so a later portion can reuse them |
| `run.json` | Run ID, start time, Gateway URL, and the commit tested |

## Done by Hand

These steps of the plan aren't automated; the plan's Parts 1 and 4 cover them live.

| Step | Where |
|---|---|
| H-22 | Plan step 8.1: the GitLab pipeline for the release tag |
| H-24 | Plan step 8.2: a walk through the code's structure |
| The screen half of every GUI step | Plan Part 3: the tester checks what the browser shows |

## How Some Steps Work

- **Emails:** the release has no email provider. The driver reads what would be sent from the service logs: `auth: notification: {...}` lines from Auth and `[email] ...` lines from Checkout (`lib/mail.ts`).
- **Payment outcomes:** chosen by the payment token's text (`lib/checkout.ts` `TOKENS`; the full table is in `services/checkout/README.md`). Three test-only markers were added to the stub for the FQT: `lost_response` (E-38, E-39), `void_fails_once` (E-39, F-23), and `delay_<n>s` (E-40, H-4).
- **Forced database failures** (E-37, G-28 to G-31): a test-only trigger makes one write fail, and is dropped straight after the step (`withFailingWrite` in `lib/checkout.ts`).
- **Different source IPs** (B-35 to B-40): the driver sets `X-Forwarded-For`. Every request gets its own random test address unless a step pins one, so failed logins in different steps never add up to a lockout by accident.
- **Migrations** (H-23): the driver creates a throwaway database in the cluster's Postgres, reaches it through a port-forward on local port 15432, and runs the project's own `db:migrate` tool against it: apply everything, roll each service all the way back, apply again, checking the tables after each pass. The database is dropped afterwards; the deployment's own database is never touched.
- **Data changes** (C-30, C-31, D-11, E-36, E-40): products are created and changed with psql against `search.products` (`lib/catalog.ts`), the plan's data-management path. The driver's own test products (SKU `FQT-…`, named "FQT …") are removed at the end of every run, and by `npm run fqt:restore` if a run was stopped partway, so the storefront shows only the real catalog.
- **Who wrote what** (G-35, G-38): every service connects to the database as the same user, so the driver briefly adds the client's address to the statement log and maps addresses to pods.
- **Log windows** (F-13, F-20, G-28 to G-41): a step that reads "the log since it started" takes that moment from the cluster's clock (`clusterNow()` in `lib/kube.ts`), not this computer's, and keeps only the lines stamped at or after it. The two clocks can drift apart, especially after the computer sleeps.
- **Retries:** a request that is safe to repeat (a read, setting a value, or a confirmation with its Idempotency-Key) is sent once more if its kept-alive connection turns out to have been closed by a restart. Any other request (adding to a cart, registering) goes on a connection of its own, so it is never sent twice.

## Known Findings

Behavior the driver found that differs from the plan or is a defect. The tests check what the plan requires, so these show as FAIL until fixed, or the plan's wording should change:

- **A-5 (security):** if the cluster's database password secret was created before `k8s/up.sh` generated random ones, it's the old documented development password, which is in the git history. Recreate the cluster: `bash k8s/down.sh && bash k8s/up.sh`.

## Layout

```
fqt/
  vitest.config.ts   portions in order, one at a time; reporter; results folder
  global-setup.ts    cleans up after a stopped run, checks the deployment, applies
                     and restores the run-wide settings
  portion-setup.ts   closes each portion's port-forwards when it ends
  reporter.ts        the one-line-per-step output
  settings.ts        npm run fqt:prepare / fqt:restore
  lib/               shared driver code: HTTP and evidence, kubectl and psql,
                     customers, catalog, checkout, emails, run state, and the
                     clean-up after a stopped run
  portions/          one file per portion, A to H
```

### Adding or changing a step

Name it `'<ID> <action> → <expected>'` with the ID padded to four characters (`'E-9 '`), so the lines line up. Use `api()` for client calls, `internal()` for internal routes, and `expectStatus` / `expectError` for checks: they record evidence and give readable failure messages. Get customers with `customer('C-01')`, which logs in fresh each time. Restore any setting you change in a `finally`. Steps a script can't do don't go in the driver; list them under [Done by Hand](#done-by-hand) and in the plan.
