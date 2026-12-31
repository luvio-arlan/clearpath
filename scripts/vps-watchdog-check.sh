#!/bin/sh
# Read existing Linux recovery settings. Do not install timers or change live policy.
set -eu
export LC_ALL=C

if [ "$#" -gt 1 ] || [ "${1:---check}" != --check ]; then
  echo 'Usage: sh vps-watchdog-check.sh [--check]' >&2
  exit 2
fi

for key in kernel.panic kernel.panic_on_oops kernel.hung_task_timeout_secs kernel.hung_task_panic kernel.softlockup_panic; do
  value=$(sysctl -n "$key" 2>/dev/null) || value=unknown
  case "${value#-}" in ''|*[!0-9]*) value=unknown ;; esac
  printf '%s=%s\n' "$key" "$value"
done

for unit in vps-net-watchdog.timer vps-watchdog.timer; do
  active=$(systemctl show "$unit" -p ActiveState --value 2>/dev/null) || active=unknown
  enabled=$(systemctl show "$unit" -p UnitFileState --value 2>/dev/null) || enabled=unknown
  case "$active" in active|inactive|failed|activating|deactivating) ;; *) active=unknown ;; esac
  case "$enabled" in enabled|enabled-runtime|disabled|masked|static) ;; *) enabled=unknown ;; esac
  printf '%s.active=%s %s.enabled=%s\n' "$unit" "$active" "$unit" "$enabled"
done
