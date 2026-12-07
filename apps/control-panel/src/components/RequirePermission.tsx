import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { deniedTitle, useCan, type PermissionRequirement } from "../lib/permissions";

/**
 * Route element guard (inside ProtectedRoute's shell): renders the page only when the user satisfies
 * `perm`, otherwise a "no permission" panel in place of the page -- for pages whose data the api itself
 * refuses to users without the key (Stream settings, System status, Users, Audit log). Pages that every
 * logged-in user may read stay open and gate their actions instead. A UI hint; the api enforces it.
 */
export function RequirePermission({
  perm,
  any = false,
  children,
}: {
  perm: PermissionRequirement;
  any?: boolean;
  children: ReactNode;
}) {
  const allowed = useCan(perm, any ? "any" : "all");
  if (allowed) return <>{children}</>;
  return <NoPermission detail={deniedTitle(perm, any ? "any" : "all")} />;
}

export function NoPermission({ detail }: { detail?: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white/60 px-6 py-16 text-center">
      <h2 className="text-lg font-medium text-slate-700">No permission</h2>
      <p className="mt-2 max-w-md text-sm text-slate-500">
        {detail ?? "You don't have permission to open this page."} Ask an administrator if you need it.
      </p>
      <Link to="/" className="mt-4 text-sm font-medium text-slate-700 underline">
        Back to dashboard
      </Link>
    </div>
  );
}
