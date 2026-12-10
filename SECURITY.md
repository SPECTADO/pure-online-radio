# Security Policy

## Supported versions

Security fixes go into the latest release only. There are no backports: upgrade to the newest version
(`docker compose pull && docker compose up -d`, see the README's upgrade notes and the `CHANGELOG.md` entry of each
release).

| Version        | Supported |
| -------------- | --------- |
| latest release | yes       |
| anything older | no        |

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Report it privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**
([direct link](https://github.com/SPECTADO/pure-online-radio/security/advisories/new)). Only the maintainers see the
report.

Include what you can of:

- the version (the image tag, or the commit) and how the stack is deployed;
- what an attacker needs (no login, a logged-in user and which permissions, a remote feed or relay, ...);
- steps to reproduce, or a proof of concept;
- what the attacker gains.

You can expect a first answer within a week. A confirmed problem is fixed in a new release, described in
`CHANGELOG.md` under **Security**, and the report is credited unless you ask otherwise. Please give us the time to
release the fix before you publish details.

## Scope

In scope: the code in this repository and the published images (`ghcr.io/spectado/pure-online-radio/*`), in the
deployment the README describes (everything behind the bundled Caddy webserver).

Out of scope: an install that exposes internal services (Postgres, Redis, NATS, Garage, Icecast's admin interface,
the api's port) directly to the internet, placeholder secrets left in `.env`, and vulnerabilities in third-party
software that are not reachable through this stack. Report those to their own projects.

## What the stack already does

The README's [Security](README.md#security) section lists the protections in place (media type handling, outbound
request confinement, sessions and revocation, CORS, secrets) and what each release fixed.
