"use client";

import {
  type CSSProperties,
  Fragment,
  useEffect,
  useState,
} from "react";
import type { Highlighter } from "shiki";
import { cn } from "@/lib/utils";

export type AgentCodeLanguage =
  | "bash"
  | "css"
  | "diff"
  | "json"
  | "text"
  | "tsx"
  | "typescript";

export interface AgentCodeToken {
  content: string;
  offset: number;
  light?: string;
  dark?: string;
}

export type AgentCodeTokenLines = AgentCodeToken[][];

export interface AgentCodeProps {
  code: string;
  language?: AgentCodeLanguage;
  className?: string;
}

export interface AgentCodeLineProps {
  code: string;
  tokens?: AgentCodeToken[];
  className?: string;
}

const LIGHT_THEME = "github-light-high-contrast";
const DARK_THEME = "github-dark-high-contrast";
let agentCodeHighlighter: Promise<Highlighter> | null = null;
const tokenCache = new Map<string, AgentCodeTokenLines>();

function getAgentCodeHighlighter() {
  if (!agentCodeHighlighter) {
    // On demand: a static import put Shiki in the first load of every page
    // that shows a snippet, for colours that arrive after the text anyway.
    agentCodeHighlighter = import("shiki").then(({ createHighlighter }) =>
      createHighlighter({
        themes: [LIGHT_THEME, DARK_THEME],
        langs: ["bash", "css", "diff", "json", "tsx", "typescript"],
      }),
    );
    // A failed download must not leave every later snippet without colours.
    agentCodeHighlighter.catch(() => {
      agentCodeHighlighter = null;
    });
  }
  return agentCodeHighlighter;
}

const LANGUAGE_ALIASES: Record<string, AgentCodeLanguage> = {
  bash: "bash", sh: "bash", shell: "bash", zsh: "bash",
  css: "css", diff: "diff", json: "json",
  tsx: "tsx", jsx: "tsx",
  ts: "typescript", typescript: "typescript", js: "typescript", javascript: "typescript",
};

/** The grammar for a free-form label (`"sh"`, `"ts"`), or `"text"` when there is none. */
export function agentCodeLanguage(label: string | undefined): AgentCodeLanguage {
  return (label && LANGUAGE_ALIASES[label.toLowerCase()]) || "text";
}

function tokenCacheKey(code: string, language: AgentCodeLanguage) {
  return `${language}\u0000${code}`;
}

export function useAgentCodeTokens(
  code: string,
  language: AgentCodeLanguage,
) {
  const key = tokenCacheKey(code, language);
  const cached = tokenCache.get(key);
  const [result, setResult] = useState<{
    key: string;
    code: string;
    language: AgentCodeLanguage;
    lines: AgentCodeTokenLines;
  } | null>(cached ? { key, code, language, lines: cached } : null);

  // Cache hits resolve during render (the documented derived-state adjustment
  // pattern) so the effect only ever schedules the async highlight.
  if (result?.key !== key && cached) {
    setResult({ key, code, language, lines: cached });
  }

  useEffect(() => {
    // Plain text has nothing to colour; don't load the highlighter for it.
    if (language === "text" || tokenCache.get(key)) return;

    let cancelled = false;
    getAgentCodeHighlighter().then((highlighter) => {
      if (cancelled) return;
      const lines = highlighter
        .codeToTokensWithThemes(code, {
          lang: language,
          themes: {
            light: LIGHT_THEME,
            dark: DARK_THEME,
          },
        })
        .map((line) =>
          line.map((token) => ({
            content: token.content,
            offset: token.offset,
            light: token.variants.light?.color,
            dark: token.variants.dark?.color,
          })),
      );
      tokenCache.set(key, lines);
      setResult({ key, code, language, lines });
    }).catch(() => {
      // The snippet stays plain text.
    });
    return () => {
      cancelled = true;
    };
  }, [code, key, language]);

  if (result?.key === key) return result.lines;
  if (result?.language === language && code.startsWith(result.code)) {
    return result.lines;
  }
  return null;
}

export function AgentCodeLine({
  code,
  tokens,
  className,
}: AgentCodeLineProps) {
  return (
    <span className={className}>
      {tokens
        ? tokens.map((token) => (
            <span
              key={`${token.offset}-${token.content}`}
              style={
                {
                  "--agent-code-light": token.light ?? "currentColor",
                  "--agent-code-dark": token.dark ?? token.light ?? "currentColor",
                } as CSSProperties
              }
              className="text-[var(--agent-code-light)] dark:text-[var(--agent-code-dark)]"
            >
              {token.content}
            </span>
          ))
        : code}
    </span>
  );
}

export function AgentCode({
  code,
  language = "bash",
  className,
}: AgentCodeProps) {
  const tokens = useAgentCodeTokens(code, language);
  const lines: Array<{ content: string; offset: number }> = [];
  let offset = 0;
  for (const content of code.split("\n")) {
    lines.push({ content, offset });
    offset += content.length + 1;
  }

  return (
    <pre
      className={cn(
        "m-0 overflow-x-auto whitespace-pre font-mono text-xs leading-5 text-foreground/85",
        className,
      )}
    >
      <code>
        {lines.map((line, index) => (
          <Fragment key={line.offset}>
            <AgentCodeLine code={line.content} tokens={tokens?.[index]} />
            {index < lines.length - 1 ? "\n" : null}
          </Fragment>
        ))}
      </code>
    </pre>
  );
}
