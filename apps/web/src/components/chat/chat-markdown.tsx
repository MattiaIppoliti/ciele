"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CodeBlock } from "@/components/agents/code-block";
import type { AgentCodeLanguage } from "@/components/agents/agent-code";
import { cn } from "@/lib/utils";
import type { CitationItem } from "@/components/agents/citations";
import { createContext, useContext, type ReactNode } from "react";
import { remarkInlineCitations } from "./remark-inline-citations";

export type InlineCitationRenderer = (
  citation: CitationItem,
  index: number,
) => ReactNode;

/** Languages the shared shiki highlighter bundles; everything else is plain. */
const CODE_LANGUAGES: readonly AgentCodeLanguage[] = [
  "bash",
  "diff",
  "json",
  "tsx",
  "typescript",
];

function codeLanguage(className: string | undefined): AgentCodeLanguage {
  const match = /language-([\w-]+)/.exec(className ?? "");
  const lang = match?.[1];
  if (lang === "ts") return "typescript";
  if (lang === "sh" || lang === "shell" || lang === "zsh") return "bash";
  return CODE_LANGUAGES.find((known) => known === lang) ?? "text";
}

const LINK_CLASS = "font-medium underline underline-offset-2 hover:opacity-80";

/** True inside a markdown link, where an image must not nest a second one. */
const InsideLink = createContext(false);

/**
 * An image in an answer becomes a link to it. The address can come from text
 * the model read, and a browser requests an `<img>` on sight, so rendering one
 * would let that text send the conversation to any host without a click.
 */
function ImageLink({ src, alt }: { src?: unknown; alt?: string }) {
  const insideLink = useContext(InsideLink);
  const url =
    typeof src === "string" && /^https?:\/\//i.test(src) && URL.canParse(src)
      ? src
      : null;
  const label = alt?.trim() || (url ? new URL(url).hostname : "");
  if (!url || insideLink) return <>{label}</>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
      {label}
    </a>
  );
}

/**
 * Renders assistant markdown (bold, italic, links, lists, headings, code,
 * tables) inside a chat bubble. Shared by the Widget, the admin Preview and
 * the Inbox transcript so every surface reads a reply the same way.
 * Links always open in a new tab: the widget lives in an iframe. Images render
 * as links, never as images (see `ImageLink`).
 */
export function ChatMarkdown({
  text,
  className,
  inlineSources = [],
  renderCitation,
}: {
  text: string;
  className?: string;
  inlineSources?: readonly CitationItem[];
  /** The Preview supplies its renderer so other chat surfaces load no popup code. */
  renderCitation?: InlineCitationRenderer;
}) {
  return (
    <div className={cn("space-y-2 [overflow-wrap:anywhere]", className)}>
      <ReactMarkdown
        remarkPlugins={
          inlineSources.length > 0 && renderCitation
            ? [
                remarkGfm,
                [
                  remarkInlineCitations,
                  {
                    citations: inlineSources,
                  },
                ],
              ]
            : [remarkGfm]
        }
        components={{
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          a: ({ href, children, node }) => {
            const index = node?.properties["data-citation-index"];
            const citation =
              typeof index === "number" ? inlineSources[index] : undefined;
            if (citation && typeof index === "number" && renderCitation) {
              return (
                <>
                  {node?.properties["data-citation-numeric"] ? null : children}
                  {renderCitation(citation, index)}
                </>
              );
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className={LINK_CLASS}
              >
                <InsideLink.Provider value={true}>{children}</InsideLink.Provider>
              </a>
            );
          },
          img: ({ src, alt }) => <ImageLink src={src} alt={alt} />,
          strong: ({ children }) => (
            <strong className="font-semibold">{children}</strong>
          ),
          em: ({ children }) => <em className="italic">{children}</em>,
          h1: ({ children }) => (
            <h1 className="text-lg leading-snug font-semibold">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-base leading-snug font-semibold">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-[0.9375rem] leading-snug font-semibold">
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4 className="text-sm leading-snug font-semibold">{children}</h4>
          ),
          ul: ({ children }) => (
            <ul className="list-disc space-y-1 pl-5">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal space-y-1 pl-5">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-current/20 pl-3 opacity-90">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="border-current/15" />,
          code: ({ children, className: codeClassName }) => {
            // react-markdown marks fenced blocks with a language- class; bare
            // inline code has none. Fenced blocks render through the beui
            // CodeBlock (shiki highlighting, copy feedback).
            const block = /language-/.test(codeClassName ?? "");
            return block ? (
              <CodeBlock
                code={String(children).replace(/\n$/, "")}
                language={codeLanguage(codeClassName)}
                className="my-1 text-xs"
              />
            ) : (
              <code className="rounded bg-black/10 px-1 py-0.5 font-mono text-[0.85em]">
                {children}
              </code>
            );
          },
          // Fenced blocks already carry their own surface via CodeBlock; the
          // wrapping <pre> must not add a second box around it.
          pre: ({ children }) => <>{children}</>,
          table: ({ children }) => (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                {children}
              </table>
            </div>
          ),
          th: ({ children }) => (
            <th className="border-b border-current/20 px-2 py-1.5 font-semibold">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border-b border-current/10 px-2 py-1.5 align-top">
              {children}
            </td>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
