---
spoor_id: 880a5f81-4972-4e18-8349-20885fc9d84b
adr: 46
title: "v0.10.0 account security: OTP + passkeys; passkey replaces the password or is the second step; voluntary with an ADMIN require switch; 30-day trusted browsers; OTP key derived from JWT_SECRET"
status: accepted
date: 2026-12-17
deciders: [Ladislav Soukup]
drafted_from: [m137]
tags: [security, auth, 2fa, passkeys]
anchors: [docs/briefs/v0.10.0-account-security.md, packages/shared-types/src/dto/account-security.ts, packages/database/prisma/schema.prisma]
---
# v0.10.0 account security: OTP + passkeys; passkey replaces the password or is the second step; voluntary with an ADMIN require switch; 30-day trusted browsers; OTP key derived from JWT_SECRET

## Context
v0.10.0 adds OTP and passkey support to account security. The owner approved a brief that sets the login flow, the enforcement policy, and key handling. The work is on `feat/account-security` and is not released. Upgrades must not require a new environment variable.

## Decision
We will let a passkey either replace the password at login or act as the second step after it. The second factor is voluntary, with an ADMIN switch (off by default) that requires it from everyone starting at the next login. A trusted browser skips only the second step, for 30 days. We use JWT_SECRET to derive the key that encrypts OTP secrets.

## Consequences
- Trade-off: changing JWT_SECRET makes existing OTP setups unreadable. Recovery codes and passkeys keep working.
- Upgrades need no new configuration variable.
- Each user gets 10 single-use recovery codes. A user manager can reset a factor under the password-reset rules.
- Trade-off: three new packages are added: `@simplewebauthn/server`, `@simplewebauthn/browser`, and `uqr`.

## Alternatives considered
- Passkey only, with no second step after the password (rejected: only one of the two).
- Second factor voluntary only, with no ADMIN switch (rejected).
- Second factor mandatory for ADMIN accounts (rejected).
- Trusted browser replaced by asking for the second step every time (rejected).
- A separate variable for the OTP encryption key (rejected).
