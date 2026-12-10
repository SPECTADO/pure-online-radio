---
spoor_id: edb81fef-78af-4c53-9de9-168ee2d21ad4
adr: 37
title: A release tag retags the images main built for that commit (same digest) and creates a GitHub Release; it never rebuilds
status: proposed
date: 2026-12-09
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m113]
tags: [release, ci, docker]
anchors: [.github/workflows/docker-publish.yml]
---
# A release tag retags the images main built for that commit (same digest) and creates a GitHub Release; it never rebuilds

## Context
Before this change, pushing a `vX.Y.Z` tag rebuilt the images, so the version tag had a different digest than the `:sha-96a067e` and `:edge` images that main built. The owner requires that a package version tag point at the same code and the same image as its git tag.

## Decision
We use the image that main already built as the single source for releases. Tag runs skip build and publish. A release job checks that the tag's commit is on main, waits up to 60 minutes for the `:sha-<7>` image, and retags it with `imagetools create` as `X.Y.Z`, `X.Y` and `latest`. `latest` moves only for the newest stable tag.

## Consequences
- The version tag, the `:sha-<7>` tag and `:edge` all resolve to the same digest, so each release image can be traced to its commit.
- A GitHub Release is created with the CHANGELOG section and an image table listing the package link, pull command and digest.
- A release can be redone with `workflow_dispatch` and the `tag` input.
- Trade-off: a release waits on main's image build and can take up to 60 minutes to start publishing.
- Trade-off: tags whose commit is not on main are rejected, so release tags must come from main.

## Alternatives considered
- Build on tag and skip main: `:edge` would lag behind the release.
- Push digests from main runs at tag time: racy when main and a tag are pushed together.
