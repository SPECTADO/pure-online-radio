/** Shared by apiClient (403 message) and lib/permissions (UI); a separate module so apiClient doesn't
 * import React/authStore code. */
export const FORBIDDEN_MESSAGE = "You don't have permission to do that.";
