#!/usr/bin/env bash
# Installs (or upgrades) Slice Network Monitor on Ubuntu or Debian. One command on the server:
#
#   curl -fsSL https://github.com/NickOCorley/network-monitor/releases/latest/download/install.sh | sudo bash
#
# or, from a Windows PC with the repository: .\deploy\deploy.ps1 you@server (see deploy/README.md).
#
# What it does:
#   - installs Docker, Compose, jq and curl from the distribution's packages if they're missing;
#   - puts everything in /opt/network-monitor;
#   - on a new install, generates this server's secrets (openssl rand) as files in secrets/, which
#     only root can open, so no two installs share a password or key and nobody has to edit them;
#   - pulls the published image, starts it, and sets up the updater (systemd);
#   - prints the address and the one-time setup code for creating the admin account.
#
# There's no .env to edit. Change the port or network later with `sudo network-monitor config`;
# everything else is on the portal's Settings page. Running it again upgrades the scripts and keeps
# the secrets, the data, the settings and the version.
#
# The release's install.sh carries the updater and the systemd units inside it (NM_BUNDLE at the
# end); run from the repository's deploy folder, it uses the files next to it instead.

set -euo pipefail
umask 027

usage() {
  cat <<'EOF'
Usage: install.sh [options]        (piped: curl … | sudo bash -s -- [options])

  --version X.Y.Z    install this version (default: the newest published one)
  --port N           port for the portal (default 8080)
  --lan              use the server's own network: the portal can then see the MAC address and
                     vendor of hosts on the server's subnets
  --image REF        image to use (default ghcr.io/nickocorley/network-monitor)
  --registry-user U  with NM_REGISTRY_TOKEN set in the environment: log in for a private image
EOF
}

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
die() { printf '\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }
have_tty() { { : </dev/tty; } 2>/dev/null; }

NM_DIR=/opt/network-monitor
CONFIG="$NM_DIR/install.json"
SECRETS="$NM_DIR/secrets"
APP_UID=1001 # the "nextjs" user in the image (group 1001 too)
# The folder this script is in, when it's run from a file (not when piped from curl).
SRC=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); fi

# The whole install is one function, called on the last line: when the script is piped from curl,
# nothing runs until all of it has arrived.
main() {
  local IMAGE=ghcr.io/nickocorley/network-monitor IMAGE_SET=0 VERSION="" PORT="" LAN=0 REG_USER=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --version) VERSION=${2:-}; shift 2 ;;
      --port) PORT=${2:-}; shift 2 ;;
      --lan) LAN=1; shift ;;
      --image) IMAGE=${2:-}; IMAGE_SET=1; shift 2 ;;
      --registry-user) REG_USER=${2:-}; shift 2 ;;
      -h | --help) usage; exit 0 ;;
      *) usage >&2; die "unknown option $1" ;;
    esac
  done

  [ "$(id -u)" -eq 0 ] || die "run it with sudo (curl … | sudo bash, or sudo ./install.sh)"
  [ -z "$PORT" ] || { [[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ]; } || die "--port must be a number from 1 to 65535"
  [ -z "$VERSION" ] || [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "--version must look like 1.2.3"
  [[ "$IMAGE" =~ ^ghcr\.io/[a-z0-9._-]+/[a-z0-9._/-]+$ ]] || die "--image must be a lowercase ghcr.io image"

  # The updater script and systemd units: next to this file, or unpacked from inside it.
  if [ -z "$SRC" ] || [ ! -f "$SRC/network-monitor" ]; then
    [ -n "$NM_BUNDLE" ] || die "the updater isn't next to install.sh. Run it from the repository's deploy folder, or use the install.sh attached to a release."
    SRC=$(mktemp -d)
    trap 'rm -rf -- "$SRC"' EXIT
    printf '%s' "$NM_BUNDLE" | base64 -d | tar -xzf - -C "$SRC" || die "this installer is damaged. Download it again."
  fi
  for f in network-monitor systemd/network-monitor-updater.service systemd/network-monitor-updater.path systemd/network-monitor-updater.timer; do
    [ -f "$SRC/$f" ] || die "$f is missing from the installer"
  done

  # ---------------------------------------------------------------- packages

  if ! command -v apt-get >/dev/null; then
    command -v docker >/dev/null && command -v jq >/dev/null && command -v curl >/dev/null && command -v openssl >/dev/null ||
      die "this script installs packages with apt (Ubuntu/Debian). Install docker, the compose plugin, jq, curl and openssl first."
  fi
  local missing=()
  command -v docker >/dev/null || missing+=(docker.io)
  command -v jq >/dev/null || missing+=(jq)
  command -v curl >/dev/null || missing+=(curl)
  command -v openssl >/dev/null || missing+=(openssl)
  if [ ${#missing[@]} -gt 0 ]; then
    say "Installing ${missing[*]}"
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}" ca-certificates >/dev/null
  fi
  if ! docker compose version >/dev/null 2>&1; then
    say "Installing Docker Compose"
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-v2 >/dev/null 2>&1 ||
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-plugin >/dev/null 2>&1 ||
      die "couldn't install Docker Compose v2"
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true

  # ----------------------------------------------------------------- folders

  say "Installing to $NM_DIR"
  mkdir -p "$NM_DIR/bin" "$NM_DIR/state/requests" "$NM_DIR/state/app" "$NM_DIR/backups" "$SECRETS"
  install -m 0755 "$SRC/network-monitor" "$NM_DIR/bin/network-monitor"
  [ ! -f "$SRC/README.md" ] || install -m 0644 "$SRC/README.md" "$NM_DIR/README.md"
  ln -sf "$NM_DIR/bin/network-monitor" /usr/local/bin/network-monitor
  # The app (uid 1001 in the container) may write only its requests and its setup code; the rest of
  # state/ is root's, so it can't tamper with what the updater writes.
  chown root:root "$NM_DIR" "$NM_DIR/state" && chmod 0755 "$NM_DIR" "$NM_DIR/state"
  chown "$APP_UID:$APP_UID" "$NM_DIR/state/requests" "$NM_DIR/state/app" && chmod 0700 "$NM_DIR/state/requests" "$NM_DIR/state/app"
  chown root:root "$NM_DIR/backups" "$SECRETS" && chmod 0700 "$NM_DIR/backups" "$SECRETS"

  # ---------------------------------------------------------------- registry

  # Image to read: the one this server already uses, unless --image says otherwise.
  [ "$IMAGE_SET" = 1 ] || [ ! -f "$CONFIG" ] || IMAGE=$(jq -r '.image // empty' "$CONFIG" 2>/dev/null || echo "$IMAGE")
  [[ "$IMAGE" =~ ^ghcr\.io/[a-z0-9._-]+/[a-z0-9._/-]+$ ]] || die "the image in $CONFIG must be a lowercase ghcr.io image"
  local repo=${IMAGE#ghcr.io/}
  local token_url="https://ghcr.io/token?scope=repository:${repo}:pull&service=ghcr.io"
  local REG_FILE="$SECRETS/registry" REG_TOKEN=""

  registry_login() {
    printf '%s' "$REG_TOKEN" | docker login ghcr.io -u "$REG_USER" --password-stdin >/dev/null || die "GitHub didn't accept that user name and token"
    (umask 077 && printf 'REGISTRY_USER=%s\nREGISTRY_TOKEN=%s\n' "$REG_USER" "$REG_TOKEN" >"$REG_FILE")
  }

  # Called when the image can't be read anonymously: it's private, so ask for a token that can read it.
  # Asked on the terminal, not stdin, which is the script itself when it's piped from curl.
  ask_credentials() {
    have_tty || die "$IMAGE couldn't be read. If it's private, re-run with --registry-user <github user> and NM_REGISTRY_TOKEN set."
    say "$IMAGE couldn't be read without signing in, so it's probably private."
    say "Enter a GitHub account and a token that can read it (a classic personal access token with only read:packages)."
    read -r -p "GitHub user name: " REG_USER </dev/tty
    read -r -s -p "Token (not shown): " REG_TOKEN </dev/tty
    echo
    registry_login
  }

  if [ -n "$REG_USER" ]; then
    [ -n "${NM_REGISTRY_TOKEN:-}" ] || die "--registry-user needs NM_REGISTRY_TOKEN set to a GitHub token with read:packages"
    REG_TOKEN=$NM_REGISTRY_TOKEN
    registry_login
  elif [ -f "$REG_FILE" ]; then
    REG_USER=$(grep -m1 '^REGISTRY_USER=' "$REG_FILE" | cut -d= -f2-)
    REG_TOKEN=$(grep -m1 '^REGISTRY_TOKEN=' "$REG_FILE" | cut -d= -f2-)
  fi

  latest_published() {
    local t
    if [ -n "$REG_USER" ]; then
      t=$(printf 'user = "%s:%s"\n' "$REG_USER" "$REG_TOKEN" | curl -fsS --max-time 20 -K - "$token_url" | jq -r '.token // empty')
    else
      t=$(curl -fsS --max-time 20 "$token_url" | jq -r '.token // empty')
    fi
    printf 'Authorization: Bearer %s\n' "$t" | curl -fsS --max-time 20 -H @- "https://ghcr.io/v2/${repo}/tags/list?n=1000" |
      jq -r '.tags[]?' | { grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' || true; } | sort -V | tail -n1
  }

  # ---------------------------------------------------------------- settings

  # install.json: what this server runs. Written here and by `network-monitor`; nobody edits it.
  write_config() {
    local tmp
    tmp=$(mktemp "$NM_DIR/.tmp.XXXXXX")
    cat >"$tmp"
    chmod 0644 "$tmp"
    mv -f -- "$tmp" "$CONFIG"
  }

  local new_install changes
  if [ ! -f "$CONFIG" ]; then
    if [ -z "$VERSION" ]; then
      VERSION=$(latest_published) || true
      if [ -z "$VERSION" ] && [ -z "$REG_USER" ]; then
        ask_credentials
        VERSION=$(latest_published) || true
      fi
      [ -n "$VERSION" ] || die "couldn't find a published version of $IMAGE (is a release out, and can this server reach ghcr.io?)"
    fi
    jq -n --arg image "$IMAGE" --arg version "$VERSION" --argjson port "${PORT:-8080}" --argjson lan "$([ "$LAN" = 1 ] && echo true || echo false)" \
      '{image: $image, version: $version, port: $port, lan: $lan}' | write_config
    new_install=1
  else
    say "Keeping this server's settings and version ($CONFIG)"
    changes=$(jq -n --arg image "$([ "$IMAGE_SET" = 1 ] && echo "$IMAGE")" --arg port "$PORT" --argjson lan "$LAN" \
      '{} + (if $image != "" then {image: $image} else {} end)
          + (if $port != "" then {port: ($port | tonumber)} else {} end) + (if $lan == 1 then {lan: true} else {} end)')
    jq --argjson c "$changes" '. + $c' "$CONFIG" | write_config
    new_install=0
  fi

  # ----------------------------------------------------------------- secrets

  # Each secret is made once, here, and never leaves this server. The folder is root's alone (0700);
  # the files are readable by the app's group so Docker can hand them to the containers.
  local pgdata="${COMPOSE_PROJECT_NAME:-network-monitor}_pgdata"
  if [ ! -s "$SECRETS/postgres_password" ] && docker volume inspect "$pgdata" >/dev/null 2>&1; then
    die "a database from an earlier install is still here (Docker volume $pgdata), but its password file isn't.
       Put $SECRETS back from a backup, or remove the old database with: docker volume rm $pgdata"
  fi
  local made=()
  new_secret() { # name bytes
    [ -s "$SECRETS/$1" ] && return 0
    (umask 077 && openssl rand -hex "$2" >"$SECRETS/$1.tmp") && mv -f -- "$SECRETS/$1.tmp" "$SECRETS/$1"
    made+=("$1")
  }
  new_secret postgres_password 32
  new_secret session_secret 48
  chown "root:$APP_UID" "$SECRETS/postgres_password" "$SECRETS/session_secret"
  chmod 0440 "$SECRETS/postgres_password" "$SECRETS/session_secret"
  [ ! -f "$REG_FILE" ] || { chown root:root "$REG_FILE"; chmod 0600 "$REG_FILE"; }
  [ ${#made[@]} -eq 0 ] || say "Generated new secrets for this server: ${made[*]}"

  "$NM_DIR/bin/network-monitor" write-compose

  # ------------------------------------------------------------------- start

  say "Downloading and starting the portal"
  local ref
  ref="$(jq -r .image "$CONFIG"):$(jq -r .version "$CONFIG")"
  cant_download() {
    [ "$new_install" = 0 ] || rm -f -- "$CONFIG" "$NM_DIR/compose.yaml"
    if [ -z "$REG_USER" ]; then
      die "couldn't download $ref. If the image is private, re-run with --registry-user <github user> and NM_REGISTRY_TOKEN set."
    fi
    die "couldn't download $ref"
  }
  if ! (cd "$NM_DIR" && docker compose pull -q); then
    if docker image inspect "$ref" >/dev/null 2>&1; then
      say "Couldn't download $ref; using the copy already on this server"
    elif [ -z "$REG_USER" ] && have_tty; then
      ask_credentials
      (cd "$NM_DIR" && docker compose pull -q) || cant_download
    else
      cant_download
    fi
  fi
  (cd "$NM_DIR" && docker compose up -d --remove-orphans)

  install -m 0644 "$SRC"/systemd/network-monitor-updater.{service,path,timer} /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now network-monitor-updater.path network-monitor-updater.timer >/dev/null

  say "Waiting for it to be ready"
  local cid st=""
  for _ in $(seq 1 60); do
    cid=$(cd "$NM_DIR" && docker compose ps -q web)
    st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$cid" 2>/dev/null || true)
    [ "$st" = healthy ] && break
    sleep 5
  done
  [ "$st" = healthy ] || { (cd "$NM_DIR" && docker compose logs --tail 30 web) || true; die "the portal didn't become healthy. See the log above, or: sudo network-monitor logs"; }
  systemctl start network-monitor-updater.service || true # first check for updates

  # Another version on an existing server: the updater backs up the database first, and puts the
  # current version back if the new one doesn't start.
  if [ "$new_install" = 0 ] && [ -n "$VERSION" ] && [ "$VERSION" != "$(jq -r .version "$CONFIG")" ]; then
    say "Switching to $VERSION"
    "$NM_DIR/bin/network-monitor" update "$VERSION" >/dev/null 2>&1 || true
    jq -e '.ok and .to == $v' --arg v "$VERSION" "$NM_DIR/state/last-result.json" >/dev/null 2>&1 ||
      die "$(jq -r '.message // "the update to '"$VERSION"' failed"' "$NM_DIR/state/last-result.json" 2>/dev/null || echo "the update to $VERSION failed")"
  fi

  local url
  local scheme=https
  [ "$(jq -r '.https | tostring' "$CONFIG")" != false ] || scheme=http
  url="$scheme://$(hostname -I | awk '{print $1}'):$(jq -r .port "$CONFIG")"
  echo
  say "Slice Network Monitor $(jq -r .version "$CONFIG") is running at $url"
  if [ "$scheme" = https ]; then
    echo
    echo "  It uses a self-signed HTTPS certificate for now, so your browser warns the first time: continue"
    echo "  to the site. Install your own certificate under Settings > HTTPS certificate."
    echo "  (This one's fingerprint: sudo network-monitor certificate)"
  fi
  if [ -s "$NM_DIR/state/app/setup-code" ]; then
    echo
    echo "  Create the admin account: open $url/setup"
    echo "  Setup code: $(cat "$NM_DIR/state/app/setup-code")"
    echo
    echo "  (Show the code again with: sudo network-monitor setup-code)"
  elif [ "$new_install" = 1 ]; then
    echo "  Show the setup code with: sudo network-monitor setup-code"
  fi
  echo
  echo "  Manage it with: network-monitor help"
}

# Filled in for releases by .github/scripts/bundle-installer.sh: the updater, the systemd units and
# the README, as a base64 tar.gz. Empty in the repository.
NM_BUNDLE='' # bundle

main "$@"
