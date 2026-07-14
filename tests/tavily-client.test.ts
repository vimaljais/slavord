import assert from "node:assert/strict";
import test from "node:test";
import { TavilySearchClient } from "../src/search/tavily-client.ts";

test("searches recent news with bounded Tavily results", async () => {
  let requestQuery = "";
  let requestOptions: Record<string, unknown> = {};
  const client = new TavilySearchClient({
    apiKey: "tvly-test",
    search: async (query, options) => {
      requestQuery = query;
      requestOptions = options;
      return {
        query,
        answer: "A current answer.",
        responseTime: 0.2,
        images: [],
        requestId: "request-1",
        results: [{
          title: "Current story",
          url: "https://example.test/story",
          content: "x".repeat(2_000),
          score: 0.9,
          publishedDate: "2026-07-14",
        }],
      };
    },
  });

  const result = await client.search({ query: "latest AI news", topic: "news" });
  assert.equal(requestQuery, "latest AI news");
  assert.deepEqual(requestOptions, {
    topic: "news",
    searchDepth: "fast",
    maxResults: 5,
    includeAnswer: "basic",
    includeRawContent: false,
    days: 7,
  });
  assert.equal(result.results[0]?.content.length, 1_000);
  assert.equal(result.results[0]?.publishedDate, "2026-07-14");
});

test("requires a Tavily API key", () => {
  assert.throws(() => new TavilySearchClient({ apiKey: "" }), /TAVILY_API_KEY is required/);
});