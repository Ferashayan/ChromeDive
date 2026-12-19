import { describe, expect, it } from "vitest";
import { startMockFireworks } from "../eval/mock-fireworks.mjs";

const MOCK_USER_PROMPT = [
  "User goal: Enter 10 in cell B2 and click 'Sum'",
  "Active mode: act",
  "<untrusted_page_dom>",
  "page|http://127.0.0.1/sheet|Sheet|1280x860|0,0|delta=false",
  "elements[2]:",
  "1|input|input|text|Cell B2|-|V",
  "2|button|button|-|Sum|Sum|V",
  "</untrusted_page_dom>",
].join("\n");

function mockRequestBody(extra: Record<string, unknown> = {}) {
  return {
    model: "mock-model",
    response_format: { type: "json_schema", json_schema: { name: "AgentPlan", strict: true, schema: { type: "object" } } },
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: MOCK_USER_PROMPT },
    ],
    ...extra,
  };
}

async function postMock(endpoint: string, body: Record<string, unknown>) {
  return fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test" },
    body: JSON.stringify(body),
  });
}

describe("mock-fireworks HTTP server — pacing, repair-once, reject-stream", () => {
  it("paces SSE chunks: TTFT delay, burst events, schema key order", async () => {
    const mock = await startMockFireworks({ streamTtftMs: 40, streamChunkDelayMs: 15, streamChunkChars: 20, streamBurstTokens: 2 });
    try {
      const t0 = Date.now();
      const res = await postMock(mock.endpoint, mockRequestBody({ stream: true }));
      expect(res.status).toBe(200);
      const text = await res.text();
      const elapsed = Date.now() - t0;
      const events = text.match(/"delta":\{"content"/g) ?? [];
      expect(events.length).toBeGreaterThan(1);
      // TTFT + one delay per subsequent burst event (minus timer tolerance).
      expect(elapsed).toBeGreaterThanOrEqual(40 + (events.length - 1) * 15 - 10);
      const content = events
        .map((_, i) => {
          const all = [...text.matchAll(/"delta":\{"content":("(?:\\.|[^"\\])*")\}/g)];
          return JSON.parse(all[i]![1]!);
        })
        .join("");
      const plan = JSON.parse(content);
      expect(Object.keys(plan)).toEqual(["steps", "mode", "summary"]);
      expect(plan.steps.some((s: { type: string }) => s.type === "type")).toBe(true);
      expect(text).toContain("data: [DONE]");
      const st = mock.stats() as { streaming: number; streamTtftMs: number; streamChunkDelayMs: number; streamChunkChars: number; streamBurstTokens: number };
      expect(st.streaming).toBe(1);
      expect([st.streamTtftMs, st.streamChunkDelayMs, st.streamChunkChars, st.streamBurstTokens]).toEqual([40, 15, 20, 2]);
    } finally {
      await mock.close();
    }
  });

  it("repairOnce: two invalid non-repair answers, then the repair request gets the valid plan", async () => {
    const mock = await startMockFireworks({ repairOnce: true });
    try {
      const first = await postMock(mock.endpoint, mockRequestBody({ stream: true }));
      const firstText = await first.text();
      const firstContent = [...firstText.matchAll(/"delta":\{"content":("(?:\\.|[^"\\])*")\}/g)].map((m) => JSON.parse(m[1]!)).join("");
      expect(JSON.parse(firstContent).steps).toEqual([]);
      const second = await postMock(mock.endpoint, mockRequestBody());
      const secondJson = (await second.json()) as { choices: Array<{ message: { content: string } }> };
      expect(JSON.parse(secondJson.choices[0]!.message.content).steps).toEqual([]);
      const repairBody = mockRequestBody();
      repairBody.messages.push({ role: "assistant", content: secondJson.choices[0]!.message.content });
      repairBody.messages.push({ role: "user", content: "Your previous reply was invalid. Validation error: steps must have 1..8 items. Return a corrected AgentPlan." });
      const third = await postMock(mock.endpoint, repairBody);
      const thirdJson = (await third.json()) as { choices: Array<{ message: { content: string } }> };
      expect(JSON.parse(thirdJson.choices[0]!.message.content).steps.length).toBeGreaterThan(0);
      const st = mock.stats() as { invalidServed: number; repairs: number; plannerErrors: number };
      expect(st.invalidServed).toBe(2);
      expect(st.repairs).toBe(1);
      expect(st.plannerErrors).toBe(0);
    } finally {
      await mock.close();
    }
  });

  it("rejectStream: stream requests get HTTP 400, non-stream gets the plan", async () => {
    const mock = await startMockFireworks({ rejectStream: true });
    try {
      const rejected = await postMock(mock.endpoint, mockRequestBody({ stream: true }));
      expect(rejected.status).toBe(400);
      const ok = await postMock(mock.endpoint, mockRequestBody());
      expect(ok.status).toBe(200);
      const json = (await ok.json()) as { choices: Array<{ message: { content: string } }> };
      expect(JSON.parse(json.choices[0]!.message.content).mode).toBe("act");
      const st = mock.stats() as { streamRejected: number; nonStreamServed: number };
      expect(st.streamRejected).toBe(1);
      expect(st.nonStreamServed).toBe(1);
    } finally {
      await mock.close();
    }
  });
});
