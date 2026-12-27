#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"

definition_flags=(--channelID "$channel" --name "$chaincode_name" --version "$version" --sequence "$sequence" --signature-policy "$policy")

ready() {
  local container org
  for container in peer0.org1.example.com peer0.org2.example.com orderer.example.com ca_org1 ca_org2 ca_orderer; do
    [[ $(docker inspect --format '{{.State.Running}}' "$container") == true ]] || fail "Fabric container is unavailable: $container"
  done
  for org in 1 2; do
    peer_as "$org" lifecycle chaincode querycommitted -C mychannel -n basic
  done
}

peer_joined() {
  local channels
  channels=$(peer_as "$1" channel list) || fail "Could not query Org$1 channel membership"
  grep -Fxq "$channel" <<<"$channels"
}

prepare_channel() {
  local channels org
  ready
  channels=$(osnadmin channel list -o localhost:7053 --no-status --ca-file "$orderer_ca" \
    --client-cert "$orderer_admin_tls/server.crt" --client-key "$orderer_admin_tls/server.key")
  jq -e '.channels | type == "array"' <<<"$channels" >/dev/null
  if jq -e --arg channel "$channel" '.channels | any(.name == $channel)' <<<"$channels" >/dev/null; then
    if peer_joined 1 && peer_joined 2; then
      printf 'Both peers already joined %s.\n' "$channel"
      return
    fi
    prepare_workdir
    peer_as 1 channel fetch 0 "$workdir/genesis.block" "${orderer_flags[@]}" -c "$channel"
    for org in 1 2; do
      if ! peer_joined "$org"; then
        peer_as "$org" channel join -b "$workdir/genesis.block"
      fi
    done
  else
    prepare_workdir
    # Invoke only the official channel helper. The network.sh wrapper can start or reset a network.
    bash scripts/createChannel.sh "$channel" 2 8 false 0
  fi
  peer_joined 1 && peer_joined 2 || fail "Both peers must join $channel"
}

query() {
  local expected_version=${1:-$version} expected_sequence=${2:-$sequence}
  local org definition decoded_policy roles principal
  for org in 1 2; do
    peer_joined "$org" || fail "Org$org is not on $channel"
    definition=$(peer_as "$org" lifecycle chaincode querycommitted -C "$channel" -n "$chaincode_name" --output json)
    jq -e --arg version "$expected_version" --argjson sequence "$expected_sequence" \
      '.version == $version and .sequence == $sequence and .approvals.Org1MSP and .approvals.Org2MSP' \
      <<<"$definition" >/dev/null || fail "Org$org does not report the expected $expected_version/$expected_sequence definition"
    decoded_policy=$(jq -r '.validation_parameter' <<<"$definition" | base64 -d |
      configtxlator proto_decode --type common.ApplicationPolicy)
    jq -e '.signature_policy as $p |
      ($p.rule.n_out_of.n == 2) and
      ([$p.rule.n_out_of.rules[].signed_by] | sort == [0, 1]) and
      ([$p.identities[].principal_classification] == ["ROLE", "ROLE"])' <<<"$decoded_policy" >/dev/null
    roles=$(while IFS= read -r principal; do
      printf '%s' "$principal" | base64 -d | configtxlator proto_decode --type common.MSPRole || exit 1
      printf '\n'
    done < <(jq -r '.signature_policy.identities[].principal' <<<"$decoded_policy"))
    jq -es 'map([.msp_identifier, .role]) | sort == [["Org1MSP", "PEER"], ["Org2MSP", "PEER"]]' \
      <<<"$roles" >/dev/null
    printf 'Org%s verified the committed definition and %s policy.\n' "$org" "$policy"
    jq '{version, sequence, endorsement_plugin, validation_plugin, approvals}' <<<"$definition"
  done
}

upgrade() {
  local definition package_id org installed approvals approved
  local peers=(--peerAddresses "$(peer_endpoint 1)" --tlsRootCertFiles "$(peer_tls 1)"
    --peerAddresses "$(peer_endpoint 2)" --tlsRootCertFiles "$(peer_tls 2)")
  install -d -m 700 "$fabric_work"
  exec 9>"$fabric_work/lifecycle.lock"
  flock 9
  ready
  peer_joined 1 && peer_joined 2 || fail "Both peers must be on the existing $channel channel"
  definition=$(peer_as 1 lifecycle chaincode querycommitted -C "$channel" -n "$chaincode_name" --output json)
  if jq -e --arg version "$version" --argjson sequence "$sequence" \
    '.version == $version and .sequence == $sequence' <<<"$definition" >/dev/null; then
    query
    return
  fi
  query "$previous_version" "$previous_sequence"

  npm --prefix "$repo_root/chaincode" ci
  npm --prefix "$repo_root/chaincode" run build
  prepare_workdir
  mkdir "$workdir/package"
  cp "$repo_root"/chaincode/{package.json,package-lock.json} "$workdir/package/"
  cp -R "$repo_root/chaincode/dist" "$workdir/package/"
  # The staged package contains compiled JavaScript and the standalone npm lock.
  bash scripts/packageCC.sh "$chaincode_name" "$workdir/package" javascript "$version"
  package_id=$(peer lifecycle chaincode calculatepackageid "$chaincode_name.tar.gz")
  for org in 1 2; do
    installed=$(peer_as "$org" lifecycle chaincode queryinstalled --output json)
    if ! jq -e --arg id "$package_id" '.installed_chaincodes | any(.package_id == $id)' <<<"$installed" >/dev/null; then
      peer_as "$org" lifecycle chaincode install "$chaincode_name.tar.gz"
    fi
    if approved=$(peer_as "$org" lifecycle chaincode queryapproved -C "$channel" -n "$chaincode_name" \
      --sequence "$sequence" --output json 2>/dev/null); then
      jq -e --arg id "$package_id" --arg version "$version" \
        '.version == $version and .source.Type.LocalPackage.package_id == $id' <<<"$approved" >/dev/null ||
        fail "Org$org already approved a different package for sequence $sequence"
    else
      peer_as "$org" lifecycle chaincode approveformyorg "${orderer_flags[@]}" "${definition_flags[@]}" --package-id "$package_id"
    fi
  done
  approvals=$(peer_as 1 lifecycle chaincode checkcommitreadiness "${definition_flags[@]}" --output json)
  jq -e '.approvals.Org1MSP and .approvals.Org2MSP' <<<"$approvals" >/dev/null
  peer_as 1 lifecycle chaincode commit "${orderer_flags[@]}" "${definition_flags[@]}" "${peers[@]}"
  query
  ready
}

case "${1:-}" in
  ready) ready ;;
  channel) prepare_channel ;;
  deploy|upgrade) upgrade ;;
  query) query ;;
  query-legacy) query "$previous_version" "$previous_sequence" ;;
  *) fail "Usage: bash scripts/fabric/network.sh {ready|channel|upgrade|query|query-legacy}" ;;
esac
