// The help reader at /manage/help and /manage/help/:slug. Readable without a login (the pages hold no
// secrets), and loaded as its own chunk (React.lazy in App.tsx) so the panel's main bundle does not carry the
// pages.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Link, NavLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { helpContent, helpImageUrl, type HelpPage } from "./content";
import { Markdown, helpPath } from "./MarkdownView";
import { searchHelp } from "./search";

const allPages: HelpPage[] = [helpContent.index, ...helpContent.pages];

function decodeHash(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    // A malformed %-escape in a hand-typed URL: look the id up as written.
    return hash.slice(1);
  }
}

/**
 * Scrolls to `#anchor` (or the top) on every page or hash change, and moves keyboard focus to the page after an
 * in-help navigation, so a screen reader or keyboard user starts reading the new page, not the old link.
 */
function useScrollToHash(pageKey: string, mainRef: RefObject<HTMLElement | null>) {
  const { hash } = useLocation();
  const firstRender = useRef(true);
  useEffect(() => {
    const id = hash ? decodeHash(hash) : "";
    const target = id ? document.getElementById(id) : null;
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
    if (firstRender.current) firstRender.current = false;
    else mainRef.current?.focus({ preventScroll: true });
  }, [pageKey, hash, mainRef]);
}

function HelpSearch() {
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => searchHelp(allPages, query), [query]);

  const focusResult = (index: number) => {
    const links = listRef.current?.querySelectorAll<HTMLAnchorElement>("a");
    if (!links || links.length === 0) return;
    if (index < 0) inputRef.current?.focus();
    else links[Math.min(index, links.length - 1)]?.focus();
  };

  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusResult(0);
    } else if (e.key === "Enter" && hits[0]) {
      e.preventDefault();
      setQuery("");
      void navigate(helpPath(hits[0].page.slug));
    } else if (e.key === "Escape") {
      setQuery("");
    }
  };

  const onResultKey = (e: KeyboardEvent<HTMLAnchorElement>, index: number) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusResult(index + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusResult(index - 1);
    } else if (e.key === "Escape") {
      setQuery("");
      inputRef.current?.focus();
    }
  };

  return (
    <div className="relative">
      <label htmlFor={`${listId}-input`} className="sr-only">
        Search help
      </label>
      <input
        id={`${listId}-input`}
        ref={inputRef}
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onInputKey}
        placeholder="Search help…"
        autoComplete="off"
        aria-controls={hits.length > 0 ? listId : undefined}
        aria-describedby={`${listId}-status`}
        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
      />
      <p id={`${listId}-status`} role="status" className="sr-only">
        {query.trim() ? `${hits.length} ${hits.length === 1 ? "page matches" : "pages match"}` : ""}
      </p>
      {query.trim() && (
        <div className="mt-2 rounded-md border border-slate-200 bg-white shadow-sm">
          {hits.length === 0 ? (
            <p className="px-3 py-2 text-sm text-slate-500">No page matches.</p>
          ) : (
            <ul id={listId} ref={listRef} aria-label="Search results" className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {hits.map((hit, i) => (
                <li key={hit.page.slug ?? "index"}>
                  <Link
                    to={helpPath(hit.page.slug)}
                    onClick={() => setQuery("")}
                    onKeyDown={(e) => onResultKey(e, i)}
                    className="block px-3 py-2 hover:bg-slate-50 focus:bg-slate-100 focus:outline-none"
                  >
                    <span className="block text-sm font-medium text-slate-900">{hit.page.title}</span>
                    <span className="mt-0.5 block text-xs leading-5 text-slate-500">{hit.snippet}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  `block rounded-md px-3 py-1.5 text-sm transition-colors ${
    isActive ? "bg-slate-900 font-medium text-white" : "text-slate-600 hover:bg-slate-100"
  }`;

function HelpNav() {
  return (
    <nav aria-label="Help pages" className="flex flex-col gap-4">
      <NavLink to="/help" end className={navLinkClass}>
        Contents
      </NavLink>
      {helpContent.sections.map(({ section, pages }) => (
        <div key={section}>
          <p className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{section}</p>
          <ul className="flex flex-col gap-0.5">
            {pages.map((p) => (
              <li key={p.slug}>
                <NavLink to={helpPath(p.slug)} className={navLinkClass}>
                  {p.title}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function PrevNext({ page }: { page: HelpPage }) {
  const at = allPages.indexOf(page);
  const prev = at > 0 ? allPages[at - 1] : null;
  const next = at >= 0 && at < allPages.length - 1 ? allPages[at + 1] : null;
  if (!prev && !next) return null;
  return (
    <nav aria-label="Previous and next page" className="mt-12 flex justify-between gap-4 border-t border-slate-200 pt-6">
      {prev ? (
        <Link to={helpPath(prev.slug)} rel="prev" className="group text-sm">
          <span className="block text-xs text-slate-400">Previous</span>
          <span className="font-medium text-slate-700 group-hover:text-slate-900">← {prev.title}</span>
        </Link>
      ) : (
        <span />
      )}
      {next && (
        <Link to={helpPath(next.slug)} rel="next" className="group text-right text-sm">
          <span className="block text-xs text-slate-400">Next</span>
          <span className="font-medium text-slate-700 group-hover:text-slate-900">{next.title} →</span>
        </Link>
      )}
    </nav>
  );
}

export function HelpView() {
  const { slug } = useParams();
  const page = slug === undefined ? helpContent.index : helpContent.pages.find((p) => p.slug === slug);
  const pageKey = slug ?? "";
  const mainRef = useRef<HTMLElement>(null);

  // Declared before the title effect so it captures the panel's title. "Back to the control panel" stays in this tab: give the panel its own title back.
  useEffect(() => {
    const panelTitle = document.title;
    return () => {
      document.title = panelTitle;
    };
  }, []);
  useEffect(() => {
    document.title = `${page ? page.title : "Page not found"} · Help · Spectado`;
  }, [page]);
  useScrollToHash(pageKey, mainRef);

  return (
    <div className="min-h-full bg-white">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6">
          <Link to="/help" className="text-base font-semibold text-slate-900">
            Spectado Help
          </Link>
          <Link to="/" className="text-sm font-medium text-slate-600 hover:text-slate-900">
            ← Back to the control panel
          </Link>
        </div>
      </header>
      <div className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-8 md:flex-row">
        <aside className="md:w-64 md:shrink-0">
          <div className="flex flex-col gap-6 md:sticky md:top-6 md:max-h-[calc(100vh-3rem)] md:overflow-y-auto">
            <HelpSearch />
            <HelpNav />
          </div>
        </aside>
        <main ref={mainRef} tabIndex={-1} className="min-w-0 max-w-3xl flex-1 focus:outline-none">
          {page ? (
            <article>
              <Markdown blocks={page.blocks} currentPath={helpPath(page.slug)} imageUrl={helpImageUrl} />
              <PrevNext page={page} />
            </article>
          ) : (
            <div className="rounded-md border border-slate-200 bg-slate-50 px-6 py-8">
              <h1 className="text-xl font-semibold text-slate-900">Page not found</h1>
              <p className="mt-2 text-sm text-slate-600">
                There is no help page called “{slug}”.{" "}
                <Link to="/help" className="font-medium text-sky-700 underline">
                  See all help pages
                </Link>
                .
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
