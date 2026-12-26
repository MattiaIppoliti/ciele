import type { ApiRequestTestResult, ConnectorOutcome, OpenAiCompatibleTestResult } from "@agent-hub/agent";

/**
 * What the console's test buttons answer in the public demo. The real ones
 * make the server call a host the caller names, which an anonymous visitor
 * must never be able to do, so nothing leaves and the outcome is written here.
 */
export const DEMO_API_REQUEST: ApiRequestTestResult = {
  ok: true,
  status: 200,
  excerpt: '{"status":"ok","sample":true}',
  extracted: [],
  parseFailed: false,
  error: null,
};

export const DEMO_MODEL_TEST: OpenAiCompatibleTestResult = {
  chat: { ok: true, detail: "Sample result. The demo contacts no model." },
  embedding: null,
};

export function demoConnectorOutcome(action: string | undefined | null): ConnectorOutcome {
  return {
    ok: true,
    action: action ?? null,
    status: 200,
    error: null,
    outputs: {},
    excerpt: "Sample result. The demo contacts no other system.",
  };
}
