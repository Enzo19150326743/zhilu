"use client";

import { ArrowUpRight, ChevronDown, Loader2, Search, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { LibrarySearchState } from "@/hooks/use-library-search";
import { excerptRange } from "@/lib/excerpt-time";
import { getLibraryDisplayTitle } from "@/lib/library-display";
import { getPlatformLabel } from "@/lib/platform-display";
import type { LibraryItem, LibraryMatch, LibrarySearchScope } from "@/lib/types";
import styles from "./LibrarySearch.module.css";

const scopes: Array<[LibrarySearchScope, string]> = [
  ["all", "全部"], ["transcript", "原文"], ["notes", "我的整理"], ["metadata", "标题与作者"]
];
const labels = {
  title: "标题", author: "作者", transcript: "原文", shownotes: "公开笔记", note: "我的整理"
};

interface Props {
  state: LibrarySearchState;
  disabled: boolean;
  loadingVideoId: string | null;
  onOpen: (item: LibraryItem, match: LibraryMatch) => void;
}

export function LibrarySearch({ state, disabled, loadingVideoId, onOpen }: Props) {
  const { input, search, loading, error, response } = state;
  const inputRef = useRef<HTMLInputElement>(null);
  const restoring = useRef(Boolean(search));

  useEffect(() => {
    if (restoring.current) {
      restoring.current = false;
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.scrollIntoView({ block: "center" });
    }
  }, []);

  const clear = () => {
    state.clear();
    inputRef.current?.focus();
  };

  return (
    <div className={styles.root}>
      <form
        role="search"
        aria-label="检索本地档案"
        className={styles.form}
        onSubmit={(event) => { event.preventDefault(); state.submit(); }}
      >
        <Search aria-hidden="true" size={17} />
        <input
          ref={inputRef}
          aria-label="搜索全部本地档案"
          type="text"
          inputMode="search"
          enterKeyHint="search"
          maxLength={120}
          disabled={disabled}
          value={input}
          autoComplete="off"
          placeholder="搜标题、作者、原文或整理"
          onChange={(event) => state.change(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) clear();
          }}
        />
        {input && (
          <button className={styles.clear} type="button" onClick={clear} aria-label="清除搜索">
            <X size={16} aria-hidden="true" />
          </button>
        )}
        <button className={styles.submit} disabled={!input.trim() || disabled || loading} type="submit">
          {loading ? <Loader2 className="animate-spin" size={16} aria-hidden="true" /> : null}
          搜索
        </button>
      </form>
      {search && (
        <section aria-label="本地搜索结果" className={styles.results}>
          <div role="group" aria-label="搜索范围" className={styles.scopes}>
            {scopes.map(([scope, label]) => (
              <button
                key={scope}
                type="button"
                aria-pressed={scope === search.scope}
                disabled={disabled}
                onClick={() => state.submit(scope)}
              >
                {label}
              </button>
            ))}
            <button className={styles.back} type="button" onClick={clear}>返回最近档案</button>
          </div>
          <p className={styles.status} role="status">
            {loading ? "正在检索本地档案…" : response ? (
              <>找到 {response.items.length}{response.has_more ? "+" : ""} 份档案
                <span>按更新时间排列，每类预览前 3 处</span>
              </>
            ) : null}
          </p>
          {error && (
            <div className={styles.notice} role="alert">
              <p>{error}</p><button type="button" onClick={state.retry}>重新搜索</button>
            </div>
          )}
          {response?.items.length === 0 && (
            <div className={styles.notice}>
              <strong>没有找到「{search.query}」</strong>
              <p>试试更短的关键词，或切换搜索范围。仅检索本机保存的档案与已加入的整理。</p>
            </div>
          )}
          {response?.items.map(({ item, matches, match_count }) => {
            const identity = item.record_key ?? item.video_id;
            return (
              <article className={styles.archive} key={identity}>
                <header>
                  <div>
                    <h3>{getLibraryDisplayTitle(item.title)}</h3>
                    <p>{getPlatformLabel(item.platform)} · {item.author || "未知作者"}</p>
                  </div>
                  <span>{loadingVideoId === identity ? "打开中…" : match_count + " 处"}</span>
                </header>
                {matches.map((hit) => {
                  const time = excerptRange(hit.start, hit.end);
                  return (
                    <button
                      className={styles.hit}
                      key={hit.kind + "-" + hit.index}
                      type="button"
                      disabled={disabled || Boolean(loadingVideoId)}
                      onClick={() => onOpen(item, hit)}
                    >
                      <span className={styles.meta}>
                        <span>{labels[hit.kind]}</span>
                        {time ? <span className="mono">{time}</span> : null}
                      </span>
                      <span className={styles.snippet}>
                        {hit.before}<mark>{hit.match}</mark>{hit.after}
                      </span>
                      <ArrowUpRight aria-hidden="true" size={17} />
                    </button>
                  );
                })}
              </article>
            );
          })}
          {response?.has_more && !error && (
            <button className={styles.more} disabled={loading || disabled} type="button" onClick={state.loadMore}>
              <ChevronDown aria-hidden="true" size={16} /> 加载更多匹配档案
            </button>
          )}
        </section>
      )}
    </div>
  );
}
