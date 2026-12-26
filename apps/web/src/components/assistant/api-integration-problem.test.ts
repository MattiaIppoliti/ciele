import { describe, expect, it } from "vitest";
import { apiIntegrationProblem } from "./api-integration-problem";

const endpoint = { name: "Ticket comments", path: "/tickets/{id}/comments", purpose: "The comments on one ticket" };

describe("apiIntegrationProblem", () => {
  it("lets a described catalogue through", () => {
    expect(apiIntegrationProblem({ baseUrl: "https://api.example.com/v1", endpoints: [endpoint] })).toBeNull();
  });

  it("asks for a base URL and at least one endpoint", () => {
    expect(apiIntegrationProblem({ baseUrl: "  ", endpoints: [endpoint] })).toBe(
      "Enter a valid base URL, e.g. https://api.example.com",
    );
    expect(apiIntegrationProblem({ baseUrl: "https://api.example.com", endpoints: [] })).toBe(
      "Describe at least one endpoint",
    );
  });

  it("names the endpoint whose purpose is missing", () => {
    const base = { baseUrl: "https://api.example.com" };
    expect(apiIntegrationProblem({ ...base, endpoints: [endpoint, { ...endpoint, purpose: " " }] })).toBe(
      'Fill in the purpose of "Ticket comments"',
    );
    expect(
      apiIntegrationProblem({ ...base, endpoints: [{ name: "", path: "/orders", purpose: "" }] }),
    ).toBe('Fill in the purpose of "/orders"');
    expect(
      apiIntegrationProblem({ ...base, endpoints: [endpoint, { name: "", path: "", purpose: "" }] }),
    ).toBe("Fill in the purpose of endpoint 2");
  });
});
