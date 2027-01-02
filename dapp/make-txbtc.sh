#!/bin/bash
# Make txBTC locks on this machine, for TAC: a share of every lock its seat is drawn for, and a check of every other maker's share.
#
#   curl -fsSL https://tacit.finance/make-txbtc.sh | bash -s -- 0xYourSeat     set it up, and leave it running for that seat
#   curl -fsSL https://tacit.finance/make-txbtc.sh | bash -s -- --status       where things stand
#   curl -fsSL https://tacit.finance/make-txbtc.sh | bash -s -- --log          follow it (Ctrl-C ends the following, not the maker)
#   curl -fsSL https://tacit.finance/make-txbtc.sh | bash -s -- --leave        no more draws; a lock already drawn is still finished
#   curl -fsSL https://tacit.finance/make-txbtc.sh | bash -s -- --stop         stop it now; the first command starts it again where it was
#
# 0xYourSeat is the account that stakes the 1,000 TAC. Its key never comes near this machine: a maker account of its own is made here,
# which needs a little ETH for gas and holds nothing else, and the pay goes to the seat. To use an account you have as the maker, put its
# key in a file only you can read:  ... | KEY_FILE=/path/to/key bash -s -- 0xYourSeat
#
# Ubuntu or Debian on x86-64, as root, with 128 GB of memory and 250 GB of free disk. It fetches the tools at the commit pinned below (git
# holds every file to it), builds them, and fetches 10 GB of public files that are held to their sha256: 15 minutes to an hour, once. Everything
# is under ~/txbtc. maker/seeds there is as secret as a key: never back it up, never copy it off.
# The whole script is one function called on the last line, so a download cut short runs nothing.
# Environment: TXBTC_HOME is where it lives (~/txbtc); TXBTC_REPO and TXBTC_COMMIT build other tools than the pinned ones.

PIN_COMMIT=3ed01b8d174e0818f379c9aafa4cdf187eaf9088
PIN_REPO=https://github.com/src-company/tacit-v2
PAGE='https://tacit.finance/prove/#txbtc'
SELF='curl -fsSL https://tacit.finance/make-txbtc.sh | bash -s --'

say() { printf '%s\n' "$*"; }
die() { printf 'make-txbtc.sh: %s\n' "$*" >&2; exit 1; }
is_addr() { case $1 in 0x*) ;; *) return 1 ;; esac; [ "${#1}" = 42 ] && case ${1#0x} in *[!0-9a-fA-F]*) return 1 ;; esac; }
same() { [ "$(printf %s "$1" | tr 'A-F' 'a-f')" = "$(printf %s "$2" | tr 'A-F' 'a-f')" ]; }

# the memory this may use: the machine's, or a container's own limit where that is less (a rented container shows the host's)
mem_gb() {
  local all lim f
  all=$(awk '/^MemTotal/{print int($2 / 1000000)}' "${TXBTC_PROC:-/proc}/meminfo")
  for f in "${TXBTC_CGROUP:-/sys/fs/cgroup}"/memory.max "${TXBTC_CGROUP:-/sys/fs/cgroup}"/memory/memory.limit_in_bytes; do
    lim=$(cat "$f" 2>/dev/null || true); case $lim in ''|*[!0-9]*) continue ;; esac
    lim=$(awk -v l="$lim" 'BEGIN{printf "%d", (l > 9e15 ? 9e6 : l / 1e9)}'); [ "$lim" -ge "$all" ] || all=$lim
  done
  echo "$all"
}

checks() {
  local mem gb cores
  [ "$(uname -s)" = Linux ] && { [ "$(uname -m)" = x86_64 ] || [ "$(uname -m)" = amd64 ]; } || die "this needs Linux on x86-64; here it is $(uname -s) on $(uname -m)."
  [ "$(id -u)" = 0 ] || die "run it as root:  curl -fsSL https://tacit.finance/make-txbtc.sh | sudo bash -s -- $1"
  command -v apt-get >/dev/null 2>&1 || die "this needs Ubuntu or Debian (apt-get). On another Linux, follow taxis/ops/README.md in $PIN_REPO by hand."
  mem=$(mem_gb); [ "$mem" -ge 125 ] || die "this machine has $mem GB of memory to give, and making a share needs 128 GB."
  mkdir -p "$H"; gb=$(df -Pk "$H" | awk 'NR==2{print int($4 / 1000000)}')
  [ "$gb" -ge "${TXBTC_MIN_GB:-130}" ] || die "$gb GB are free in $H, and a lock of three makers needs 130 GB."
  [ "$gb" -ge 250 ] || say "note: $gb GB are free in $H. That does for a lock of three makers; one of six needs about 250 GB."
  cores=$(getconf _NPROCESSORS_ONLN)
  [ "$cores" -ge 24 ] || say "note: with $cores cores a share can take longer than the 12 hours a lock gives. 32 or more is safe."
}

# a job of a share in the works: stopping it, or changing the tools under it, would throw hours away
at_work() { pgrep -f "$H/tacit-v2/taxis/.*/(taxis|taxis-ops-maker|taxis-filecheck-prove) (check-share|check|prove|make) " >/dev/null 2>&1; }

tools() { # the tools at the pinned commit
  local t=$H/tacit-v2 want=${TXBTC_COMMIT:-$PIN_COMMIT}
  case $want in *[!0-9a-f]*|'') die "not a commit: $want" ;; esac
  [ -n "${want//0/}" ] || die "this copy of the script names no tools yet."
  [ "$(git -C "$t" rev-parse HEAD 2>/dev/null || true)" != "$want" ] || return 0
  if [ -d "$t/.git" ] && at_work; then say "note: newer tools are out, and a share is in the works. Run this again once it is done to get them."; return 0; fi
  say "Fetching the tools ($(printf %s "$want" | cut -c1-9))"
  halt
  git init -q "$t"
  git -C "$t" fetch -q --depth 1 "${TXBTC_REPO:-$PIN_REPO}" "$want" </dev/null && git -C "$t" checkout -q -f --detach FETCH_HEAD || die "the tools did not download from ${TXBTC_REPO:-$PIN_REPO}"
  [ "$(git -C "$t" rev-parse HEAD)" = "$want" ] || die "what came is not commit $want: nothing was run"
}

# what runs: the account joins while the tools are still being built, then the maker goes on by itself
write_run() {
  cat > "$H/run.sh.new" <<RUN
#!/bin/bash
# made by make-txbtc.sh, and kept going by it
export HOME="${HOME:-/root}" HOLDER=$1 KEY_FILE="$2"
export PATH="\$HOME/.cargo/bin:/usr/local/go/bin:\$HOME/.foundry/bin:\$PATH"
ops="$H/tacit-v2/taxis/ops"; built="$H/built.\$(git -C "$H/tacit-v2" rev-parse HEAD)"
if [ ! -f "\$built" ]; then
  "\$ops/maker-run.sh" "$H/maker" join & j=\$!
  rc=0; "\$ops/maker-setup.sh" </dev/null || rc=\$?
  pkill -TERM -P "\$j" 2>/dev/null; kill "\$j" 2>/dev/null; wait "\$j" 2>/dev/null
  [ "\$rc" = 0 ] || { echo "the setup stopped; it goes on from there in a minute"; exit 1; }
  : > "\$built"
fi
exec "\$ops/maker-run.sh" "$H/maker"
RUN
  chmod 700 "$H/run.sh.new"; mv "$H/run.sh.new" "$H/run.sh"
}

with_systemd() { [ -d "${TXBTC_SYSTEMD:-/run/systemd/system}" ] && command -v systemctl >/dev/null 2>&1; }
loop_pid() { # of the loop that keeps it going where there is no systemd, while that process is still ours
  local p; p=$(cat "$H/loop.pid" 2>/dev/null || true); case $p in ''|*[!0-9]*) return 0 ;; esac
  case $(ps -p "$p" -o args= 2>/dev/null || true) in *"$H/loop.sh"*) printf %s "$p" ;; esac
}
running() { if with_systemd; then systemctl is-active --quiet txbtc-maker; else [ -n "$(loop_pid)" ]; fi; }
halt() {
  local p
  if with_systemd; then systemctl stop txbtc-maker 2>/dev/null || true; fi
  p=$(loop_pid); [ -z "$p" ] || kill -TERM -- "-$p" 2>/dev/null || true
  rm -f "$H/loop.pid"
}
start() { # <seat>
  ! running || return 0
  if with_systemd; then
    cat > "${TXBTC_UNITS:-/etc/systemd/system}/txbtc-maker.service" <<UNIT
[Unit]
Description=txBTC maker for $1
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/bin/bash "$H/run.sh"
Restart=always
RestartSec=60
StandardOutput=append:$H/log
StandardError=append:$H/log

[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload; systemctl enable -q txbtc-maker; systemctl start txbtc-maker
  else
    printf '#!/bin/bash\nwhile :; do bash "%s/run.sh"; sleep "${TXBTC_AGAIN:-60}"; done\n' "$H" > "$H/loop.sh"
    setsid bash "$H/loop.sh" >> "$H/log" 2>&1 </dev/null &
    echo $! > "$H/loop.pid"
    say "note: there is no systemd here, so it runs until this machine restarts. Run the same command again after that."
  fi
}
follow() { say "Following $H/log. Ctrl-C ends the following, not the maker."; tail -n "${1:-40}" -F "$H/log" 2>/dev/null; }

main() {
  set -euo pipefail
  umask 077
  H=${TXBTC_HOME:-${HOME:-/root}/txbtc}
  local seat=${1:-} key maker ops=$H/tacit-v2/taxis/ops
  export PATH="${HOME:-/root}/.cargo/bin:/usr/local/go/bin:${HOME:-/root}/.foundry/bin:$PATH"
  case $seat in
    --status|--log|--leave|--stop)
      [ -f "$H/run.sh" ] || die "nothing is set up in $H yet:  $SELF 0xYourSeat"
      HOLDER=$(cat "$H/seat"); KEY_FILE=$(cat "$H/key"); export HOLDER KEY_FILE ;;
  esac
  case $seat in
    --status)
      if running; then say "running"; else say "not running. Start it:  $SELF $HOLDER"; fi
      "$ops/maker-run.sh" "$H/maker" status; return 0 ;;
    --log) follow 60; return 0 ;;
    --leave) "$ops/maker-run.sh" "$H/maker" leave; return 0 ;;
    --stop)
      if at_work; then say "note: a share was in the works. It goes on from its last finished step when you start again, so do that well before its deadline."; fi
      halt; say "stopped. Start it again:  $SELF $HOLDER"; return 0 ;;
  esac
  is_addr "$seat" || die "give the account that holds your seat:  $SELF 0xYourSeat"
  if [ -f "$H/seat" ] && ! same "$(cat "$H/seat")" "$seat"; then die "this machine makes shares for $(cat "$H/seat"), and a maker is one seat's for good. For another seat, set TXBTC_HOME to a new folder."; fi
  checks "$seat"
  mkdir -p "$H/maker"; chmod 700 "$H"
  command -v git >/dev/null 2>&1 || { apt-get update -qq </dev/null; apt-get install -y -qq git </dev/null; }
  tools
  say "Installing what the maker's account needs (about two minutes)"
  "$ops/maker-setup.sh" first </dev/null >> "$H/log" 2>&1 || { tail -n 15 "$H/log" >&2; die "that did not work. The log is $H/log"; }
  key=${KEY_FILE:-$(cat "$H/key" 2>/dev/null || echo "$H/maker/maker.key")}
  if [ -n "${KEY_FILE:-}" ]; then [ -f "$key" ] || die "there is no file at $key"; key=$(cd "$(dirname "$key")" && pwd)/$(basename "$key"); fi
  maker=$(KEY_FILE=$key "$ops/maker-run.sh" "$H/maker" account | tail -n 1); is_addr "$maker" || die "could not read the maker's account from $key"
  printf '%s\n' "$seat" > "$H/seat"; printf '%s\n' "$key" > "$H/key"; write_run "$seat" "$key"
  start "$seat"
  say ""
  say "  Seat     $seat"
  say "  Maker    $maker"
  say ""
  if KEY_FILE=$key HOLDER=$seat DRY_RUN=1 "$ops/maker-run.sh" "$H/maker" join-pass >/dev/null 2>&1; then
    say "  Your seat has named this maker already, so there is nothing to sign. Keep at least 0.005 ETH in the maker for gas."
  else
    say "  Open this with your seat's wallet, to send the maker its gas and name it:"
    say "  $PAGE&maker=$maker"
  fi
  say ""
  say "  Then leave this machine running. It is setting itself up, 15 minutes to an hour the first time, and then waits for a draw."
  say "  Look in on it:  $SELF --status"
  say ""
  if [ -t 1 ]; then follow 5; fi
}

main "$@"
