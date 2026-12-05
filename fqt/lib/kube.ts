import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

import { FORWARD_PORTS, GATEWAY_URL, KUBE_CONTEXT, NAMESPACE, SERVICES } from './config.ts';
import type { ServiceName } from './config.ts';
import { note } from './evidence.ts';

// kubectl, always against the FQT cluster and namespace: configuration changes,
// stopping and starting services, logs, psql, and port-forwards for internal
// routes.

/** Runs kubectl and returns its stdout; throws with stderr on failure. */
export function kubectl(args: string[], input?: string): string {
  try {
    return execFileSync('kubectl', ['--context', KUBE_CONTEXT, '--namespace', NAMESPACE, ...args], {
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, MSYS_NO_PATHCONV: '1' },
    });
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new Error(`kubectl ${args.join(' ')} failed: ${e.stderr?.trim() || e.message}`);
  }
}

/**
 * Waits until a Deployment (or `statefulset/<name>`) has rolled out and the
 * Gateway reliably reaches every service again (for a moment after a restart
 * it can still answer 502 from its connection to the old pod).
 */
export function waitForRollout(target: string, timeout = '180s'): void {
  kubectl(['rollout', 'status', target.includes('/') ? target : `deployment/${target}`, `--timeout=${timeout}`]);
  const name = target.split('/').at(-1)!;
  waitForGateway((SERVICES as readonly string[]).includes(name) ? name : undefined);
}

/**
 * Blocks until the Gateway reports `service` live and ready (or, with no
 * service, answers at all) three times in a row, for up to about a minute.
 */
export function waitForGateway(service?: string): void {
  // Synchronous on purpose: callers are plain steps and setup code.
  const script = `
    const [url, service] = process.argv.slice(1);
    let ok = 0;
    for (let i = 0; i < 120 && ok < 3; i++) {
      try {
        const r = await fetch(url + '/health/services', { signal: AbortSignal.timeout(2000) });
        const body = await r.json();
        const s = body.services.find((x) => x.service === service);
        ok = !service || (s && s.live && s.ready) ? ok + 1 : 0;
      } catch { ok = 0; }
      await new Promise((r) => setTimeout(r, 500));
    }
    process.exit(ok >= 3 ? 0 : 1);`;
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', script, GATEWAY_URL, service ?? ''], { stdio: 'ignore' });
  } catch {
    throw new Error(`the Gateway at ${GATEWAY_URL} did not report ${service ?? 'itself'} healthy after a restart`);
  }
}

/** The env values a Deployment's container sets directly (not from Secrets/ConfigMaps). */
export function currentEnv(deployment: string): Record<string, string> {
  const json = kubectl(['get', 'deployment', deployment, '-o', 'jsonpath={.spec.template.spec.containers[0].env}']);
  const list = (json ? JSON.parse(json) : []) as { name: string; value?: string }[];
  return Object.fromEntries(list.filter((e) => e.value !== undefined).map((e) => [e.name, e.value!]));
}

/**
 * kubectl set env on a Deployment (null removes the variable), then waits for
 * the restart. Does nothing when every value is already as asked, so callers
 * can apply settings freely. Restarting loses the pod's log, so read any log
 * evidence first. Returns true if it restarted the service.
 */
export function setEnv(deployment: string, vars: Readonly<Record<string, string | null>>): boolean {
  const current = currentEnv(deployment);
  const changes = Object.entries(vars).filter(([name, value]) => (value === null ? name in current : current[name] !== value));
  if (changes.length === 0) return false;
  const args = changes.map(([name, value]) => (value === null ? `${name}-` : `${name}=${value}`));
  note(`kubectl set env deployment/${deployment} ${args.join(' ')}`);
  kubectl(['set', 'env', `deployment/${deployment}`, ...args]);
  waitForRollout(deployment);
  return true;
}

/** Scales a Deployment (or `statefulset/<name>`) and, when scaling up, waits for it. */
export function scale(target: string, replicas: number): void {
  const resource = target.includes('/') ? target : `deployment/${target}`;
  note(`kubectl scale ${resource} --replicas=${replicas}`);
  kubectl(['scale', resource, `--replicas=${replicas}`]);
  if (replicas > 0) waitForRollout(resource);
  else kubectl(['wait', '--for=delete', 'pod', '-l', `app=${resource.split('/')[1]}`, '--timeout=120s']);
}

/**
 * The cluster's clock now (the database's clock_timestamp(), in UTC with
 * microseconds), for starting a log window. Log lines are timestamped by the
 * cluster, whose clock (kind's node, in Docker's VM) can run ahead of or
 * behind this computer's, more so after it has slept; a window started from
 * this computer's clock could miss lines or include earlier ones.
 */
export function clusterNow(): string {
  return psql(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');`, { readOnly: true })[0]![0]!;
}

/**
 * A service's log, with timestamps (`kubectl logs --timestamps`), from every
 * pod it has (during a rollout the old and new pod both exist). With `since`
 * (from clusterNow()), only the lines logged at or after that moment.
 */
export function logs(deployment: string, since?: string): string {
  const args = ['logs', '-l', `app=${deployment}`, '--timestamps', '--tail=-1', '--max-log-requests=10'];
  if (since) args.push(`--since-time=${wholeSecond(since)}`);
  return linesSince(kubectl(args), since);
}

/** Like logs(), for the database pod. */
export function databaseLogs(since?: string): string {
  const args = ['logs', 'postgres-0', '--timestamps'];
  if (since) args.push(`--since-time=${wholeSecond(since)}`);
  return linesSince(kubectl(args), since);
}

// kubectl's --since-time takes whole seconds (it would start the window up to
// a second early), so it only narrows what is fetched; linesSince() then keeps
// exactly the lines at or after `since`, by each line's own timestamp.
const wholeSecond = (iso: string) => `${iso.slice(0, 19)}Z`;

/** A sortable key for an RFC 3339 UTC time with any number of fraction digits. */
function timeKey(iso: string): string | undefined {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/.exec(iso);
  return m ? `${m[1]}.${(m[2] ?? '').padEnd(9, '0').slice(0, 9)}` : undefined;
}

function linesSince(text: string, since?: string): string {
  const from = since && timeKey(since);
  if (!from) return text;
  return text
    .split('\n')
    .filter((line) => {
      const at = timeKey(line.split(' ', 1)[0]!);
      return at === undefined ? line !== '' : at >= from;
    })
    .join('\n');
}

/**
 * Runs SQL with psql in postgres-0 and returns the rows as arrays of column
 * values (tab-separated, unaligned). Errors throw with psql's message. Pass
 * readOnly for the FQT's read-only checks, and `database` to use a database
 * other than the deployment's (e.g. a throwaway one).
 */
export function psql(sql: string, options: { readOnly?: boolean; database?: string } = {}): string[][] {
  const script = (options.readOnly ? 'SET default_transaction_read_only = on;\n' : '') + sql;
  const db = options.database ? `"${options.database.replace(/[^a-z0-9_]/g, '')}"` : '"$POSTGRES_DB"';
  const out = kubectl(
    ['exec', '-i', 'postgres-0', '--', 'sh', '-c', `psql -U "$POSTGRES_USER" -d ${db} -v ON_ERROR_STOP=1 -q -tA -F "\t" -f -`],
    script,
  );
  return out
    .split('\n')
    .filter((line) => line !== '' && line !== 'SET')
    .map((line) => line.split('\t'));
}

/** The first column of the first row of a query, or undefined. */
export function psqlValue(sql: string): string | undefined {
  return psql(sql, { readOnly: true })[0]?.[0];
}

/** A key from one of the cluster's Secrets (k8s/lib.sh, ensure_secrets). */
export function secret(name: string, key: string): string {
  const b64 = kubectl(['get', 'secret', name, '-o', `jsonpath={.data.${key}}`]);
  return Buffer.from(b64, 'base64').toString('utf8');
}

let cachedInternalKey: string | undefined;
/** INTERNAL_API_KEY, sent as X-Internal-Key on /internal/* calls. */
export function internalKey(): string {
  return (cachedInternalKey ??= secret('service-keys', 'INTERNAL_API_KEY'));
}

const forwards = new Map<ServiceName, ChildProcess>();

/**
 * The base URL of a service reached directly, not through the Gateway, by a
 * `kubectl port-forward` started on first use. The Gateway never routes
 * /internal/*, so the driver calls internal routes this way.
 */
export async function serviceUrl(service: ServiceName): Promise<string> {
  const port = FORWARD_PORTS[service];
  const url = `http://127.0.0.1:${port}`;
  const existing = forwards.get(service);
  if (existing && existing.exitCode === null && (await reachable(url))) return url;
  existing?.kill();

  const child = spawn(
    'kubectl',
    ['--context', KUBE_CONTEXT, '--namespace', NAMESPACE, 'port-forward', `service/${service}`, `${port}:3000`],
    { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
  );
  forwards.set(service, child);
  for (let i = 0; i < 50; i++) {
    if (await reachable(url)) return url;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`kubectl port-forward to ${service} on port ${port} did not come up`);
}

/** Stops every port-forward this process started (a restarted pod breaks them anyway). */
export function closeForwards(): void {
  for (const child of forwards.values()) child.kill();
  forwards.clear();
}

/**
 * Stops `kubectl port-forward` processes still holding the driver's local
 * ports, left by a run that was stopped partway (a stale one keeps the port,
 * so a new forward can't start, and stops working once its pod restarts).
 * Only kubectl processes are stopped; returns how many.
 */
export function stopStrayForwards(): number {
  const ports = Object.values(FORWARD_PORTS);
  try {
    if (process.platform === 'win32') {
      const script =
        `Get-NetTCPConnection -LocalPort ${ports.join(',')} -State Listen -ErrorAction SilentlyContinue | ` +
        `Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { ` +
        `$p = Get-Process -Id $_ -ErrorAction SilentlyContinue; ` +
        `if ($p -and $p.ProcessName -eq 'kubectl') { Stop-Process -Id $_ -Force; $_ } }`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return out.split('\n').filter((l) => l.trim()).length;
    }
    let stopped = 0;
    for (const port of ports) {
      let pids: string[] = [];
      try {
        pids = execFileSync('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
      } catch {
        continue; // nothing listening (lsof exits 1)
      }
      for (const pid of pids) {
        const name = execFileSync('ps', ['-p', pid, '-o', 'comm='], { encoding: 'utf8' }).trim();
        if (name.endsWith('kubectl')) {
          process.kill(Number(pid));
          stopped++;
        }
      }
    }
    return stopped;
  } catch {
    return 0; // best effort: a forward that can't start still says so clearly
  }
}

async function reachable(url: string): Promise<boolean> {
  try {
    await fetch(`${url}/health`, { signal: AbortSignal.timeout(1_000) });
    return true;
  } catch {
    return false;
  }
}
