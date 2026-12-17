#!/usr/bin/env bash
# Create a Rocky Linux 10 cloud-init template (VM 9000) on Ceph storage "vmpool".
# Run on a Proxmox node (e.g. pve1) as root.
# Usage: bash create-rocky-template.sh /root/Rocky-10-GenericCloud-<version>.x86_64.qcow2 [vmid] [storage]
set -euo pipefail

IMAGE="${1:?Usage: $0 <path-to-x86_64-qcow2> [vmid] [storage]}"
VMID="${2:-9000}"
STORAGE="${3:-vmpool}"
NAME="rocky10-template"

[ -f "$IMAGE" ] || { echo "Image not found: $IMAGE" >&2; exit 1; }
case "$IMAGE" in
  *aarch64*|*arm64*) echo "This is an ARM image; the servers need x86_64." >&2; exit 1 ;;
esac
if qm status "$VMID" >/dev/null 2>&1; then
  echo "VM $VMID already exists; choose another ID or remove it first." >&2; exit 1
fi

qm create "$VMID" --name "$NAME" --memory 2048 --cores 2 --cpu host \
  --net0 virtio,bridge=vmbr0 --scsihw virtio-scsi-single --agent enabled=1
qm importdisk "$VMID" "$IMAGE" "$STORAGE"
qm set "$VMID" --scsi0 "${STORAGE}:vm-${VMID}-disk-0" --boot order=scsi0
qm set "$VMID" --ide2 "${STORAGE}:cloudinit" --serial0 socket --vga serial0
qm template "$VMID"

echo "Template $VMID ($NAME) created on $STORAGE."
echo "Clone with: qm clone $VMID 201 --name web1 --full"
