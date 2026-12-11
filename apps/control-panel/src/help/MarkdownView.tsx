// Renders the tree from markdown.ts as React elements, styled with Tailwind classes (no typography plugin).
// Text always goes in as React children, never as HTML.
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { classifyImage, classifyLink, type Align, type Block, type CalloutKind, type Inline } from "./markdown";

/** Router path of a help page; null is the index (docs/help/README.md). */
export const helpPath = (slug: string | null) => (slug ? `/help/${slug}` : "/help");

interface RenderContext {
  /** Router path of the page being rendered, for in-page `#anchor` links. */
  currentPath: string;
  /** Bundled URL of a docs/help/images file, or undefined when the build has no such file. */
  imageUrl: (file: string) => string | undefined;
}

/** The URL an image src may load from: an accepted `images/x.png` that the build bundled; otherwise null. */
function imageSrc(src: string, ctx: RenderContext): string | null {
  const file = classifyImage(src);
  return (file && ctx.imageUrl(file)) || null;
}

function renderInline(nodes: Inline[], ctx: RenderContext): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.type) {
      case "text":
        return n.value;
      case "code":
        return (
          <code key={i} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-800">
            {n.value}
          </code>
        );
      case "strong":
        return (
          <strong key={i} className="font-semibold text-slate-900">
            {renderInline(n.children, ctx)}
          </strong>
        );
      case "em":
        return <em key={i}>{renderInline(n.children, ctx)}</em>;
      case "link":
        return <MdLink key={i} href={n.href} label={renderInline(n.children, ctx)} ctx={ctx} />;
      case "image":
        // Screenshots are figures (an image alone in its paragraph); one inside text shows its alt text only.
        return n.alt;
    }
  });
}

const linkClass = "font-medium text-sky-700 underline decoration-sky-300 underline-offset-2 hover:decoration-sky-700";

function MdLink({ href, label, ctx }: { href: string; label: ReactNode[]; ctx: RenderContext }) {
  const target = classifyLink(href);
  switch (target.kind) {
    case "help":
      return (
        <Link to={`${helpPath(target.slug)}${target.hash ? `#${target.hash}` : ""}`} className={linkClass}>
          {label}
        </Link>
      );
    case "anchor":
      return (
        <Link to={`${ctx.currentPath}#${target.hash}`} className={linkClass}>
          {label}
        </Link>
      );
    case "external":
      return (
        <a href={target.href} target="_blank" rel="noopener noreferrer" className={linkClass}>
          {label}
        </a>
      );
    case "refused":
      // Not a scheme we trust (javascript:, data:, ...) or a path the panel cannot show: the text only.
      return <span>{label}</span>;
  }
}

const headingClass: Record<number, string> = {
  1: "mb-3 text-3xl font-semibold tracking-tight text-slate-900",
  2: "mt-10 mb-3 border-b border-slate-200 pb-2 text-2xl font-semibold text-slate-900",
  3: "mt-8 mb-2 text-xl font-semibold text-slate-900",
  4: "mt-6 mb-2 text-base font-semibold text-slate-900",
};

const calloutClass: Record<CalloutKind, { box: string; label: string }> = {
  tip: { box: "border-emerald-500 bg-emerald-50", label: "text-emerald-800" },
  note: { box: "border-sky-500 bg-sky-50", label: "text-sky-800" },
  warning: { box: "border-amber-500 bg-amber-50", label: "text-amber-800" },
};

const alignClass = (a: Align | undefined) => (a === "center" ? "text-center" : a === "right" ? "text-right" : "text-left");

function renderBlocks(blocks: Block[], ctx: RenderContext, inList = false): ReactNode[] {
  return blocks.map((b, i) => {
    switch (b.type) {
      case "heading": {
        const level = Math.min(b.level, 4);
        const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4";
        return (
          <Tag key={i} id={b.id} className={`scroll-mt-6 ${headingClass[level]}`}>
            {renderInline(b.children, ctx)}
          </Tag>
        );
      }
      case "paragraph":
        return (
          <p key={i} className={inList ? "my-1" : "my-4"}>
            {renderInline(b.children, ctx)}
          </p>
        );
      case "figure": {
        const url = imageSrc(b.src, ctx);
        // An unknown or foreign src never becomes an <img>: the alt text stands in for it.
        if (!url) return <p key={i} className={inList ? "my-1" : "my-4"}>{b.alt}</p>;
        return (
          <figure key={i} className="my-6">
            <a href={url} target="_blank" rel="noopener noreferrer" title="Open the full-size image">
              <img
                src={url}
                alt={b.alt}
                loading="lazy"
                decoding="async"
                className="max-w-full rounded-md border border-slate-200 shadow-sm"
              />
            </a>
            {b.alt && <figcaption className="mt-2 text-sm text-slate-500">{b.alt}</figcaption>}
          </figure>
        );
      }
      case "list": {
        const items = b.items.map((item, j) => (
          <li key={j} className="pl-1">
            {renderBlocks(item.children, ctx, true)}
          </li>
        ));
        const spacing = inList ? "my-1" : "my-4";
        return b.ordered ? (
          <ol key={i} start={b.start === 1 ? undefined : b.start} className={`${spacing} list-decimal space-y-1 pl-6`}>
            {items}
          </ol>
        ) : (
          <ul key={i} className={`${spacing} list-disc space-y-1 pl-6`}>
            {items}
          </ul>
        );
      }
      case "code":
        return (
          <pre
            key={i}
            className="my-4 overflow-x-auto rounded-md bg-slate-900 px-4 py-3 font-mono text-sm leading-relaxed text-slate-100"
          >
            <code>{b.value}</code>
          </pre>
        );
      case "hr":
        return <hr key={i} className="my-8 border-slate-200" />;
      case "blockquote":
        return (
          <blockquote key={i} className="my-4 border-l-4 border-slate-300 pl-4 text-slate-600">
            {renderBlocks(b.children, ctx, true)}
          </blockquote>
        );
      case "callout": {
        const style = calloutClass[b.kind];
        return (
          <aside key={i} className={`my-4 rounded-r-md border-l-4 px-4 py-3 ${style.box}`}>
            <p className={`text-sm font-semibold ${style.label}`}>{b.label}</p>
            {renderBlocks(b.children, ctx, true)}
          </aside>
        );
      }
      case "table":
        return (
          <div key={i} className="my-4 overflow-x-auto">
            <table className="min-w-full border-collapse text-sm">
              <thead>
                <tr>
                  {b.header.map((cell, c) => (
                    <th
                      key={c}
                      className={`border border-slate-200 bg-slate-50 px-3 py-2 font-semibold text-slate-900 ${alignClass(b.align[c])}`}
                    >
                      {renderInline(cell, ctx)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} className={`border border-slate-200 px-3 py-2 align-top ${alignClass(b.align[c])}`}>
                        {renderInline(cell, ctx)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

const noImages = () => undefined;

export function Markdown({
  blocks,
  currentPath,
  imageUrl = noImages,
}: {
  blocks: Block[];
  currentPath: string;
  /** Resolves an image file name to its bundled URL (content.ts's helpImageUrl). */
  imageUrl?: (file: string) => string | undefined;
}) {
  return (
    <div className="text-[15px] leading-7 text-slate-700">{renderBlocks(blocks, { currentPath, imageUrl })}</div>
  );
}
