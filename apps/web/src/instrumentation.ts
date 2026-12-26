import type { Instrumentation } from "next";

/**
 * Next.js instrumentation: runs once when the server process starts.
 *
 * Two startup registrations, both guarded to the Node.js runtime because each
 * pulls server-only code that must never load into the edge runtime:
 *
 * 1. The **runtime host ports** (`@agent-hub/agent`'s `host.ts`). The agent
 *    package is framework-free, so the facts only this host knows are handed to
 *    it here: reading the cached platform prompt, running work after the
 *    response is sent, and whether this deployment may relax the egress
 *    posture. All have safe defaults, so a missed registration degrades
 *    latency (or tightens security), never correctness.
 * 2. The **enterprise registration entrypoint**, so the enterprise edition can
 *    register its capability overrides before any request is served (#435). In
 *    the open-source edition that entrypoint is an inert stub, so it is a no-op.
 *
 * And two startup **assertions**. CYB-16 (#801): a production build whose
 * public origin is plain HTTP on a non-loopback host refuses to start unless
 * `CIELE_ALLOW_INSECURE_HTTP=1` says that is the intent (`lib/secure-origin.ts`
 * holds the rule). CYB-02 (#801): a deployment that talks to a
 * real database must carry `APP_ENCRYPTION_KEY`. `sealSecret` already refuses
 * to write without it, but per-write refusal surfaces as a failed Settings
 * form weeks after the misconfiguration; a process that refuses to start
 * surfaces it to the operator who caused it, at the moment they caused it.
 * The Supabase-less demo mode still lets you paste a provider key into
 * Settings, it just stores it in the in-memory store, so instead of requiring
 * a key it gets an ephemeral one: sealed values live exactly as long as the
 * store they are sealed into, and the fail-closed core stays fail-closed.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { insecurePublicOriginReason } = await import("@/lib/secure-origin");
  const insecure = insecurePublicOriginReason(process.env);
  if (insecure) throw new Error(insecure);

  const { isSupabaseConfigured } = await import("@agent-hub/db");
  if (process.env.NEXT_PUBLIC_CIELE_DEMO === "1" && isSupabaseConfigured()) {
    // The demo signs every visitor in as one Member. Beside a database that is
    // somebody's console open to the internet, so the two never start together.
    throw new Error(
      "NEXT_PUBLIC_CIELE_DEMO=1 is set on a deployment that has a database. The public demo runs without one: remove the Supabase variables, or remove NEXT_PUBLIC_CIELE_DEMO."
    );
  }
  if (!isSupabaseConfigured() && !process.env.APP_ENCRYPTION_KEY) {
    // Demo mode: the mock store is per-process memory, so a per-process key
    // is exactly as durable as what it seals. This keeps `sealSecret`
    // fail-closed without making the zero-config demo refuse a Settings form.
    const { randomBytes } = await import("node:crypto");
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  }
  if (isSupabaseConfigured() && !process.env.APP_ENCRYPTION_KEY) {
    throw new Error(
      "APP_ENCRYPTION_KEY is not set. It seals every stored credential (provider keys, SSO, help desks, application OAuth), so a Supabase-backed deployment must not start without it. Set it in the environment (deploy/bootstrap.sh generates one) and restart."
    );
  }

  const { after } = await import("next/server");
  const { registerRuntimeHost } = await import("@agent-hub/agent");
  const { getPlatformSystemPrompt } = await import("@/lib/platform");
  const { getWidgetDb } = await import("@/lib/widget-db");

  registerRuntimeHost({
    getPlatformSystemPrompt,
    // `after` keeps the invocation alive for the returned promise, which is what
    // makes it safe to hand a job drain to, see the port's contract.
    scheduleAfterResponse: (work) => after(work),
    // Dev and preview deployments may point tenant-configured requests at
    // plain-HTTP / loopback mocks; production never does. The port defaults to
    // strict, so only this registration ever relaxes it (#577).
    //
    // Tested positively, never as "not production": `VERCEL_ENV` is unset on
    // every non-Vercel host, so `!== "production"` read an absent variable as a
    // dev signal and relaxed the policy on all self-host, Docker and Desktop
    // installs. `NODE_ENV` is pinned to production by the Dockerfile and by
    // `next start`, so this keeps the carve-out for `next dev` only.
    allowRelaxedEgress: () =>
      process.env.NODE_ENV !== "production" ||
      process.env.VERCEL_ENV === "preview" ||
      process.env.VERCEL_ENV === "development",
    // The shadow pre-flight (#952). Opt-in, platform-wide and temporary: it
    // collects the traffic #953 sets its thresholds from and then goes away.
    // Read as an exact "1" so that an empty or misspelled value is off, which
    // is the direction an unclear flag should fail in when it spends money.
    preflightShadowEnabled: () => process.env.PREFLIGHT_SHADOW === "1",
    // The pre-flight routing (#953). Its own flag: observing (above) must never
    // become acting because a variable was already set. Same exact "1" rule.
    preflightRoutingEnabled: () => process.env.PREFLIGHT_ROUTING === "1",
    // The verifier's first tier (#957). Off until the shadow has shown the
    // confidences hold on real traffic: this flag decides whether an answer is
    // graded by a language model at all, so switching it on early would
    // quietly stop raising Improvements.
    verifierTierOneEnabled: () => process.env.VERIFIER_TIER_ONE === "1",
    // The approval gate (#958). Separate from the key on purpose: a decision
    // key is a credential, and setting one for the shadow pre-flight must not
    // also start halting outbound calls on live Visitor traffic.
    approvalGateEnabled: () => process.env.APPROVAL_GATE === "1",
    // The service-role client, for draining the job ledger after a response:
    // its claim functions are not executable by a signed-in Member, so a drain
    // on the request's own client was refused and waited for the nightly cron.
    // Without a service key there is no system client to offer.
    getSystemDb: () =>
      process.env.SUPABASE_SERVICE_ROLE_KEY || !isSupabaseConfigured()
        ? getWidgetDb()
        : null,
    // Tasks live in the operations layer, which the runtime does not know.
    createFlowTask: async (task) => (await import("@/lib/flow-tasks")).createFlowTask(task),
  });

  // The Rust service (#1121, map #1111). Operations named in
  // CIELE_RUST_OPERATIONS run there; every other one, and every one when any
  // of the three is unset, runs here as before. Never in the mock demo: the
  // service talks to Postgres, and the demo has none.
  const rustApiUrl = process.env.CIELE_RUST_API_URL;
  const rustApiSecret = process.env.CIELE_RUST_API_SECRET;
  const { rustOperationsFromEnv } = await import("@/lib/rust-routing");
  const rustOperations = rustOperationsFromEnv({ CIELE_RUST_OPERATIONS: process.env.CIELE_RUST_OPERATIONS });
  if (rustApiUrl && rustApiSecret && rustOperations.length > 0 && isSupabaseConfigured()) {
    const { createHttpRemoteExecutor, registerRemoteExecutor } = await import("@ciele/ops");
    registerRemoteExecutor(
      createHttpRemoteExecutor({ baseUrl: rustApiUrl, secret: rustApiSecret }),
      rustOperations
    );
  }

  await import("@/ee/register");
}

/** Caught server errors across rendering, routes and actions, without payloads. */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reportError, requestIdFromHeaders } = await import("@agent-hub/diagnostics");
  reportError("next.request", error, {
    requestId: requestIdFromHeaders({ get: (name) => {
      const value = request.headers[name];
      return typeof value === "string" ? value : null;
    } }),
    route: context.routePath,
    method: request.method,
    routeType: context.routeType,
    surface: "server",
  });
};
