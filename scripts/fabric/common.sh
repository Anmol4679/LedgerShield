# Shared settings for the existing local Fabric test network.
repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
samples=${FABRIC_SAMPLES_DIR:-"$HOME/projects/fabric-dev/fabric-samples"}
network="$samples/test-network"
fabric_work="$repo_root/.fabric"
identity_dir=${LEDGERSHIELD_IDENTITY_DIR:-"$fabric_work/identities"}
channel=ledgershield
chaincode_name=ledgershield
version=1.1.0
sequence=2
previous_version=1.0.0
previous_sequence=1
policy="AND('Org1MSP.peer','Org2MSP.peer')"
export PATH="$samples/bin:$PATH"
export FABRIC_CFG_PATH="$samples/config"
umask 077

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

org_root() {
  printf '%s/organizations/peerOrganizations/org%s.example.com\n' "$network" "$1"
}

peer_endpoint() {
  if [[ $1 == 1 ]]; then printf '%s\n' localhost:7051; else printf '%s\n' localhost:9051; fi
}

peer_tls() {
  printf '%s/peers/peer0.org%s.example.com/tls/ca.crt\n' "$(org_root "$1")" "$1"
}

peer_as() {
  local org=$1
  shift
  CORE_PEER_LOCALMSPID="Org${org}MSP" \
    CORE_PEER_MSPCONFIGPATH="$(org_root "$org")/users/Admin@org${org}.example.com/msp" \
    CORE_PEER_TLS_ENABLED=true CORE_PEER_TLS_ROOTCERT_FILE="$(peer_tls "$org")" \
    CORE_PEER_ADDRESS="$(peer_endpoint "$org")" peer "$@"
}

orderer_root="$network/organizations/ordererOrganizations/example.com"
orderer_ca="$orderer_root/tlsca/tlsca.example.com-cert.pem"
orderer_flags=(-o localhost:7050 --ordererTLSHostnameOverride orderer.example.com --tls --cafile "$orderer_ca")
orderer_admin_tls="$orderer_root/orderers/orderer.example.com/tls"

prepare_workdir() {
  install -d -m 700 "$fabric_work"
  workdir=$(mktemp -d "$fabric_work/lifecycle.XXXXXXXX")
  ln -s "$samples/config" "$workdir/config"
  mkdir "$workdir/test-network"
  for name in scripts configtx organizations; do
    ln -s "$network/$name" "$workdir/test-network/$name"
  done
  cd "$workdir/test-network"
  export TEST_NETWORK_HOME="$PWD"
  unset OVERRIDE_ORG
}
