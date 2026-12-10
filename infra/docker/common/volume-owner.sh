#!/bin/sh
# volume-owner UID:GID PATH...
#
# Hands every file under each PATH to UID:GID. Used while this stack moves its containers off root
# (docs/briefs/v0.8.5-non-root-containers.md): volumes that an older, root-running image filled must
# become writable by the unprivileged user the service now runs as.
#
#   - Only ownership changes: nothing is created, moved, rewritten or removed.
#   - Only files with another owner are touched, so a second run finds nothing to do and an
#     interrupted run simply continues. It says nothing when there is nothing to do.
#   - A PATH that does not exist is skipped.
#   - Exit status: 0 when every PATH belongs to UID:GID afterwards, 1 otherwise (not root, a
#     read-only mount, a volume driver that refuses chown, ...). The caller decides what that means.
#
# POSIX sh; runs under BusyBox (Alpine) and GNU (Debian) alike.
set -u

if [ "$#" -lt 2 ]; then
  echo "usage: volume-owner UID:GID PATH..." >&2
  exit 2
fi

owner=$1
uid=${owner%%:*}
gid=${owner##*:}
shift
case "$uid$gid" in
  *[!0-9]* | "") echo "volume-owner: UID:GID must be numeric, got '$owner'" >&2; exit 2 ;;
esac

status=0
for path in "$@"; do
  [ -e "$path" ] || continue
  # Anything not owned by the target yet? (`| head -n 1`: stop at the first hit without relying on `find -quit`.)
  foreign=$(find "$path" \( ! -user "$uid" -o ! -group "$gid" \) -print 2>/dev/null | head -n 1)
  [ -n "$foreign" ] || continue

  started=$(date +%s)
  echo "volume-owner: handing $path over to $owner (a large volume takes a while)"
  # -h: change a symlink itself, never follow it out of the volume.
  if find "$path" \( ! -user "$uid" -o ! -group "$gid" \) -exec chown -h "$owner" {} + ; then
    echo "volume-owner: $path done in $(( $(date +%s) - started )) s"
  else
    echo "volume-owner: could not hand $path over to $owner" >&2
    status=1
  fi
done
exit "$status"
