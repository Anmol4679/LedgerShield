#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"

identity_dir=$(realpath -m -- "$identity_dir")
case "$identity_dir/" in
  "$fabric_work/"*) install -d -m 700 "$fabric_work" ;;
  "$repo_root/"*) fail "Use an identity directory under .fabric or outside this checkout" ;;
esac
install -d -m 700 "$identity_dir"
[[ $(stat -c %a "$identity_dir") == 700 ]] || fail "Identity directory must be mode 700"
exec 9>"$identity_dir/.setup.lock"
flock 9

valid_msp() (
  shopt -s nullglob
  local certs=("$1"/signcerts/*.pem) keys=("$1"/keystore/*)
  [[ ${#certs[@]} == 1 && ${#keys[@]} == 1 ]] || return 1
  openssl x509 -checkend 0 -noout -in "${certs[0]}" >/dev/null 2>&1 &&
    cmp -s <(openssl x509 -pubkey -noout -in "${certs[0]}" 2>/dev/null) \
      <(openssl pkey -pubout -in "${keys[0]}" 2>/dev/null)
)

enroll_role() {
  local org=$1 role=$2 ca_port=$3
  local name="ledgershield-org$1-$2"
  local directory="$identity_dir/$name" ca="ca-org$org"
  local tls="$network/organizations/fabric-ca/org$org/tls-cert.pem"
  local registrar="$(org_root "$org")/msp"
  local secret staging
  local ca_options=(--caname "$ca" --tls.certfiles "$tls")
  local registrar_options=("${ca_options[@]}" --home "$directory" --mspdir "$registrar" --url "https://localhost:$ca_port")

  install -d -m 700 "$directory"
  [[ $(stat -c %a "$directory") == 700 ]] || fail "Identity home must be mode 700: $name"
  if [[ -e "$directory/msp" ]]; then
    valid_msp "$directory/msp" || fail "Existing MSP needs attention: $name"
    printf 'Reusing enrolled identity %s.\n' "$name"
    return
  fi
  valid_msp "$registrar" || fail "Existing enrolled CA registrar unavailable for Org$org"

  if [[ ! -s "$directory/enrollment.secret" ]]; then
    if fabric-ca-client identity list "${registrar_options[@]}" --id "$name" >/dev/null 2>&1; then
      fail "CA identity $name exists but the local enrollment secret is unavailable"
    fi
    (set -o noclobber; openssl rand -hex 24 >"$directory/enrollment.secret")
  fi
  secret=$(<"$directory/enrollment.secret")

  if ! fabric-ca-client identity list "${registrar_options[@]}" --id "$name" >/dev/null 2>&1; then
    FABRIC_CA_CLIENT_ID_SECRET="$secret" fabric-ca-client register "${registrar_options[@]}" \
      --id.name "$name" --id.type client --id.attrs "ledgershield.role=$role:ecert" \
      --id.maxenrollments 2 >/dev/null 2>&1 || fail "CA registration failed for $name"
  fi
  staging=$(mktemp -d "$directory/enroll.XXXXXXXX")
  FABRIC_CA_CLIENT_URL="https://$name:$secret@localhost:$ca_port" \
    fabric-ca-client enroll "${ca_options[@]}" --home "$staging" --mspdir "$staging/msp" \
    --enrollment.attrs ledgershield.role >/dev/null 2>&1 || fail "CA enrollment failed for $name"
  valid_msp "$staging/msp" || fail "CA enrollment did not produce a usable MSP for $name"
  mv -T "$staging/msp" "$directory/msp"
  printf 'Enrolled %s.\n' "$name"
}

for role in account-admin payment-operator risk-assessor reviewer; do
  enroll_role 1 "$role" 7054
  enroll_role 2 "$role" 8054
done
