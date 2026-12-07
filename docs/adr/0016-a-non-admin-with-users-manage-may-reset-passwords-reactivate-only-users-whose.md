---
spoor_id: f8d3097d-a764-4092-a08a-9eb02173e5ad
adr: 16
title: A non-ADMIN with users.manage may reset passwords/reactivate only users whose every key it could grant (else 403 with keys)
status: accepted
date: 2026-12-07
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m47]
tags: [auth, users, v0-4-0]
anchors: [apps/api/src/modules/users/userPolicy.ts, apps/api/src/modules/users/users.routes.ts, apps/control-panel/src/lib/userPermissions.ts]
---
# A non-ADMIN with users.manage may reset passwords/reactivate only users whose every key it could grant (else 403 with keys)

## Context
Resetting a peer's password let a non-ADMIN user with `users.manage` log in as a more privileged account, an escalation path recorded as amendment 1. The check must cover the key set a user would hold after the change, not only the target's current keys. Enforcement is server-side in `checkUpdateUser`, and the control panel mirrors it.

## Decision
We will allow a non-ADMIN actor with `users.manage` to reset passwords or reactivate a user only when the actor could grant every key that target would hold. Otherwise the request is refused with 403 and the offending keys are returned.

## Consequences
- Closes the password-reset escalation path for non-ADMIN managers.
- Refused user-management attempts are audited as `user.*Denied`, so attempts are visible.
- The control panel hides the password field and locks reactivation for users the actor cannot take over, which gives a clearer UI.
- Trade-off: the rule is duplicated in `checkUpdateUser` and `canTakeOverUser`, so the two must be kept in sync.
