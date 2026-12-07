import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AUDIT_RETENTION_DAYS, type AuditPageDTO, type AuditEventDTO } from "@spectado/shared-types";
import { apiClient } from "../lib/apiClient";
import { formatDateTime } from "../lib/format";
import { useTimeFormat } from "../lib/useTimeFormat";
import { rowActionButton } from "../lib/buttonStyles";

const PAGE_SIZE = 50;

const inputClass =
  "rounded-md border border-slate-300 px-2 py-1 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";

interface Filters {
  action: string;
  from: string;
  to: string;
  user: { id: string; label: string } | null;
}

const EMPTY_FILTERS: Filters = { action: "", from: "", to: "", user: null };

/** "YYYY-MM-DD" from a date input -> ISO at the start (or end) of that local day. */
function dayBoundary(value: string, end: boolean): string | undefined {
  if (!value) return undefined;
  const [y, m, d] = value.split("-").map(Number);
  const date = end ? new Date(y!, m! - 1, d!, 23, 59, 59, 999) : new Date(y!, m! - 1, d!);
  return date.toISOString();
}

function buildQuery(filters: Filters, page: number): string {
  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (filters.action.trim()) params.set("action", filters.action.trim());
  const from = dayBoundary(filters.from, false);
  const to = dayBoundary(filters.to, true);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  if (filters.user) params.set("userId", filters.user.id);
  return params.toString();
}

/** Compact one-line summary of an event's meta (field names, changes, file names...). */
function describeMeta(meta: Record<string, unknown>): string {
  return Object.entries(meta)
    .filter(([key]) => key !== "status")
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(" · ");
}

function actorLabel(event: AuditEventDTO): string {
  if (!event.userId) return "—";
  return event.displayName ?? event.username ?? event.userId;
}

export function AuditPage() {
  const timeFormat = useTimeFormat();
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery({
    queryKey: ["audit", filters, page],
    queryFn: () => apiClient.get<AuditPageDTO>(`/audit?${buildQuery(filters, page)}`),
    placeholderData: keepPreviousData,
    retry: false,
  });

  function update(patch: Partial<Filters>) {
    setFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
  }

  const data = query.data;
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const hasFilters = filters.action || filters.from || filters.to || filters.user;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-slate-900">Audit Log</h1>
        {data && <span className="text-sm text-slate-500">{data.total} events</span>}
      </div>

      <p className="text-sm text-slate-500">
        Logins, user changes and every change made in the control panel. Kept for {AUDIT_RETENTION_DAYS} days.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
          Action
          <input
            type="text"
            value={filters.action}
            onChange={(e) => update({ action: e.target.value })}
            placeholder='e.g. "song." or "auth.login"'
            className={`${inputClass} w-56`}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
          From
          <input type="date" value={filters.from} onChange={(e) => update({ from: e.target.value })} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
          To
          <input type="date" value={filters.to} onChange={(e) => update({ to: e.target.value })} className={inputClass} />
        </label>
        {filters.user && (
          <span className="flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-sm text-slate-700">
            User: {filters.user.label}
            <button
              type="button"
              onClick={() => update({ user: null })}
              aria-label="Clear user filter"
              className="text-slate-400 hover:text-slate-600"
            >
              ✕
            </button>
          </span>
        )}
        {hasFilters && (
          <button type="button" onClick={() => update(EMPTY_FILTERS)} className={rowActionButton}>
            Clear filters
          </button>
        )}
      </div>

      {query.isLoading && <p className="text-sm text-slate-500">Loading…</p>}

      {query.isError && (
        <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          Couldn't load the audit log: {(query.error as Error).message}
        </div>
      )}

      {data && data.items.length === 0 && <p className="text-sm text-slate-500">No events match these filters.</p>}

      {data && data.items.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Time</th>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((event) => (
                <tr key={event.id} className="align-top">
                  <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                    {formatDateTime(event.createdAt, timeFormat)}
                  </td>
                  <td className="px-4 py-3">
                    {event.userId ? (
                      <button
                        type="button"
                        onClick={() => update({ user: { id: event.userId!, label: actorLabel(event) } })}
                        className="font-medium text-slate-900 hover:underline"
                        title="Show only this user's events"
                      >
                        {actorLabel(event)}
                      </button>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => update({ action: event.action })}
                      className="font-mono text-xs text-slate-700 hover:underline"
                      title="Show only this action"
                    >
                      {event.action}
                    </button>
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {event.targetType}
                    {event.targetId && <span className="block font-mono text-xs text-slate-400">{event.targetId}</span>}
                  </td>
                  <td className="max-w-md break-words px-4 py-3 text-xs text-slate-500">{describeMeta(event.meta)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > data.pageSize && (
        <div className="flex items-center justify-end gap-3 text-sm text-slate-600">
          <button type="button" onClick={() => setPage((p) => p - 1)} disabled={page <= 1} className={rowActionButton}>
            Previous
          </button>
          <span>
            Page {page} of {pageCount}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => p + 1)}
            disabled={page >= pageCount}
            className={rowActionButton}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
