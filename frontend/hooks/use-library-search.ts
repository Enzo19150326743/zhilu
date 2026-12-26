"use client";

import { useEffect, useRef, useState } from "react";
import { apiClient } from "@/lib/api";
import type { LibrarySearchResponse, LibrarySearchScope } from "@/lib/types";

interface Search {
  query: string;
  scope: LibrarySearchScope;
}

// Held by the controller so returning from an episode keeps the search in memory.
// Neither terms nor excerpts enter browser history or persistent storage.
export function useLibrarySearch() {
  const [input, setInput] = useState("");
  const [search, setSearch] = useState<Search | null>(null);
  const [response, setResponse] = useState<LibrarySearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  function clear() {
    request.current?.abort();
    setSearch(null);
    setResponse(null);
    setError(null);
    setLoading(false);
    setInput("");
  }

  async function run(next: Search, append = false) {
    const query = next.query.trim();
    if (!query) return clear();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSearch({ ...next, query });
    setError(null);
    setLoading(true);
    if (!append) setResponse(null);
    const previous = append ? response?.items ?? [] : [];
    try {
      const page = await apiClient.searchLibrary(query, next.scope, previous.length, controller.signal);
      if (controller.signal.aborted) return;
      const unique = new Map([...previous, ...page.items].map(hit => [hit.item.record_key ?? hit.item.source_url, hit]));
      setResponse({ ...page, items: [...unique.values()] });
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e instanceof Error ? e.message : "未能读取本地档案，请重试。");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return {
    input, search, response, loading, error, clear,
    change(value: string) {
      if (!value.trim() || value.trim() !== search?.query) clear();
      setInput(value);
    },
    submit(scope: LibrarySearchScope = search?.scope ?? "all") {
      void run({ query: input, scope });
    },
    loadMore() {
      if (search && !loading && response?.has_more) void run(search, true);
    },
    retry() {
      if (search) void run(search, Boolean(response && error));
    }
  };
}

export type LibrarySearchState = ReturnType<typeof useLibrarySearch>;
