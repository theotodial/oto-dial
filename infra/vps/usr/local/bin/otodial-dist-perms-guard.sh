#!/bin/bash
# Ensure the nginx (www-data) user can read the frontend build. Guards against a build run under umask 077.
D=/var/www/oto-dial/frontend/dist
[ -d "$D" ] || exit 0
if [ -n "$(find "$D" \( -type f ! -perm -o=r \) -o \( -type d ! -perm -o=rx \) -print -quit 2>/dev/null)" ]; then
  chmod -R u=rwX,go=rX "$D" && logger -t otodial-dist-perms "fixed unreadable perms on $D"
fi
