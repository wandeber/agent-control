"use client";

import { isValidElement, useEffect, useId, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { artifactImageUrl } from "@/lib/api";
import type { ArtifactRecord } from "@/lib/types";

export function ChatMarkdown({ artifacts, text }: { artifacts: ReadonlyMap<string, ArtifactRecord>; text: string }) {
  return (
    <div className="chat-prose">
      <ReactMarkdown components={createMarkdownComponents(artifacts)} rehypePlugins={[rehypeHighlight]} remarkPlugins={[remarkGfm]}>
        {normalizeMarkdownSource(text)}
      </ReactMarkdown>
    </div>
  );
}

function normalizeMarkdownSource(text: string): string {
  // OpenCode logs can contain ANSI cursor/color sequences. They are control
  // data, not Markdown, and otherwise leak into the visible conversation.
  return text
    .replace(/\u001B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

function createMarkdownComponents(artifactByPath: ReadonlyMap<string, ArtifactRecord>): Components {
  return {
    a({ children, href }) {
      const safeHref = typeof href === "string" ? safeMarkdownHref(href) : null;
      return safeHref ? (
        <a href={safeHref} rel="noreferrer" target="_blank">
          {children}
        </a>
      ) : (
        <span>{children}</span>
      );
    },
    code({ children, className }) {
      return <code className={className}>{children}</code>;
    },
    img({ alt, src }) {
      const path = typeof src === "string" ? src : "";
      const artifact = artifactByPath.get(path);
      if (!artifact) {
        // An external image should only be requested when the reader opens it.
        const href = /^https?:\/\//i.test(path) ? safeMarkdownHref(path) : null;
        return href ? <a href={href} rel="noreferrer" target="_blank">{alt || "Open image"}</a> : <span>{alt || path}</span>;
      }
      const resolvedSrc = artifactImageUrl(artifact.artifact_id);
      if (!resolvedSrc) return <span>{alt || path}</span>;
      return (
        <a className="chat-image-link" href={resolvedSrc} rel="noreferrer" target="_blank">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img alt={alt || path} className="chat-image" decoding="async" loading="lazy" src={resolvedSrc} />
        </a>
      );
    },
    pre({ children }) {
      const child = Array.isArray(children) ? children[0] : children;
      if (isValidElement<{ children?: ReactNode; className?: string }>(child)) {
        const className = child.props.className ?? "";
        const language = /language-([\w+-]+)/.exec(className)?.[1]?.toLowerCase();
        if (language === "mermaid") {
          return <MermaidBlock chart={String(child.props.children ?? "").replace(/\n$/, "")} />;
        }
        return (
          <div className="chat-code-shell">
            {language ? <div className="chat-code-language">{language}</div> : null}
            <pre>{children}</pre>
          </div>
        );
      }
      return <pre>{children}</pre>;
    },
    table({ children }) {
      return (
        <div className="chat-table-wrap">
          <table>{children}</table>
        </div>
      );
    }
  };
}

function MermaidBlock({ chart }: { chart: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mermaidId = `mermaid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void import("mermaid")
      .then(async ({ default: mermaid }) => {
        mermaid.initialize({ securityLevel: "strict", startOnLoad: false, theme: "dark" });
        const result = await mermaid.render(mermaidId, chart);
        if (!cancelled && containerRef.current) {
          containerRef.current.innerHTML = result.svg;
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : "Mermaid diagram could not be rendered.");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [chart, mermaidId]);

  if (error) {
    return (
      <div className="chat-code-shell chat-mermaid-error">
        <div className="chat-code-language">mermaid · {error}</div>
        <pre>
          <code>{chart}</code>
        </pre>
      </div>
    );
  }

  return <div aria-label="Mermaid diagram" className="chat-mermaid" ref={containerRef} />;
}

function safeMarkdownHref(value: string): string | null {
  if (value.startsWith("#") || /^\/(?![\\/])/.test(value)) {
    return value;
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}
