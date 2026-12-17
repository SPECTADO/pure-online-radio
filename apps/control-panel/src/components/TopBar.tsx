import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { helpPathForRoute } from "../help/manifest";
import { useAuthStore } from "../lib/authStore";
import { showToast } from "../lib/toastStore";
import { usePopover } from "../lib/usePopover";
import { ApiError } from "../lib/apiClient";
import { ChangePasswordModal } from "./ChangePasswordModal";
import { EncoderStatusBadge } from "./EncoderStatusBadge";
import { ListenerCountChip } from "./ListenerCountChip";
import { MonitorControl } from "./MonitorControl";
import { PresenceIndicator } from "./PresenceIndicator";

const menuItemClass = "block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50";

export function TopBar() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const logoutEverywhere = useAuthStore((s) => s.logoutEverywhere);
  const navigate = useNavigate();
  const { isOpen, setIsOpen, ref } = usePopover<HTMLDivElement>();
  const [changingPassword, setChangingPassword] = useState(false);
  const { pathname } = useLocation();

  async function handleLogout() {
    setIsOpen(false);
    await logout();
    void navigate("/login", { replace: true });
  }

  async function handleLogoutEverywhere() {
    setIsOpen(false);
    try {
      await logoutEverywhere();
      void navigate("/login", { replace: true });
    } catch (err) {
      showToast("error", err instanceof ApiError ? err.message : "Couldn't log out everywhere");
    }
  }

  return (
    <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-6">
      <div>
        <MonitorControl />
      </div>
      <div className="flex items-center gap-4">
        <ListenerCountChip />
        <PresenceIndicator />
        <EncoderStatusBadge />
        {/* The help page for the page on screen, in a new tab so the work in progress here stays open. */}
        <Link
          to={helpPathForRoute(pathname)}
          target="_blank"
          rel="noopener"
          className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
        >
          <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-4 w-4 text-slate-400">
            <path
              fillRule="evenodd"
              d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zM8.94 6.94a1.5 1.5 0 012.56 1.06c0 .46-.2.74-.62 1.06l-.33.25C9.9 9.77 9.25 10.4 9.25 11.5a.75.75 0 001.5 0c0-.4.18-.62.62-.96l.33-.25C12.4 9.79 13 9.1 13 8a3 3 0 10-6 0 .75.75 0 001.5 0c0-.41.17-.79.44-1.06zM10 15a1 1 0 100-2 1 1 0 000 2z"
              clipRule="evenodd"
            />
          </svg>
          Help
          <span className="sr-only"> (opens in a new tab)</span>
        </Link>
        {user && (
          <div ref={ref} className="relative">
            <button
              type="button"
              onClick={() => setIsOpen((o) => !o)}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              className="flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
            >
              {user.displayName ?? user.username} <span className="text-slate-400">&middot;</span>{" "}
              <span className="text-slate-400">{user.role}</span>
              <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-4 w-4 text-slate-400">
                <path d="M5 7l5 6 5-6H5z" />
              </svg>
            </button>
            {isOpen && (
              <div
                role="menu"
                className="absolute right-0 z-20 mt-2 w-56 overflow-hidden rounded-md border border-slate-200 bg-white py-1 shadow-lg"
              >
                <p className="truncate px-4 py-2 text-xs text-slate-400">Signed in as {user.username}</p>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsOpen(false);
                    setChangingPassword(true);
                  }}
                  className={menuItemClass}
                >
                  Change password
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsOpen(false);
                    void navigate("/account/security");
                  }}
                  className={menuItemClass}
                >
                  Account security
                </button>
                <button type="button" role="menuitem" onClick={handleLogoutEverywhere} className={menuItemClass}>
                  Log out everywhere
                </button>
                <button type="button" role="menuitem" onClick={handleLogout} className={menuItemClass}>
                  Log out
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {changingPassword && <ChangePasswordModal onClose={() => setChangingPassword(false)} />}
    </header>
  );
}
