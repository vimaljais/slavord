import { tavily, type TavilySearchResponse } from "@tavily/core";

const MAX_RESULTS = 5;
const MAX_CONTENT_CHARACTERS = 1_000;

export type WebSearchTopic = "general" | "news";

export type WebSearchResult = {
  title: string;
  url: string;
  content: string;
  publishedDate?: string;
};

export type WebSearchResponse = {
  query: string;
  answer?: string;
  results: WebSearchResult[];
};

export type TavilySearchClientOptions = {
  apiKey: string;
  search?: (query: string, options: Record<string, unknown>) => Promise<TavilySearchResponse>;
};

export class TavilySearchClient {
  readonly #search: NonNullable<TavilySearchClientOptions["search"]>;

  constructor(options: TavilySearchClientOptions) {
    if (!options.apiKey) {
      throw new Error("TAVILY_API_KEY is required.");
    }
    this.#search = options.search ?? tavily({
      apiKey: options.apiKey,
      clientName: "mac-discord-voice-agent",
    }).search;
  }

  async search(
    input: { query: string; topic: WebSearchTopic },
    signal?: AbortSignal,
  ): Promise<WebSearchResponse> {
    signal?.throwIfAborted();
    const query = input.query.trim();
    if (!query) {
      throw new Error("Web search query must not be empty.");
    }
    const response = await this.#search(query, {
      topic: input.topic,
      searchDepth: "fast",
      maxResults: MAX_RESULTS,
      includeAnswer: "basic",
      includeRawContent: false,
      ...(input.topic === "news" ? { days: 7 } : {}),
    });
    signal?.throwIfAborted();
    return {
      query: response.query,
      ...(response.answer ? { answer: response.answer } : {}),
      results: response.results.slice(0, MAX_RESULTS).map((result) => ({
        title: result.title,
        url: result.url,
        content: result.content.slice(0, MAX_CONTENT_CHARACTERS),
        ...(result.publishedDate ? { publishedDate: result.publishedDate } : {}),
      })),
    };
  }
}