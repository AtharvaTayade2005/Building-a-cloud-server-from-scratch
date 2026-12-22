export interface ClusterVm {
  vmid: number;
  node: string;
  name: string;
  pool?: string;
  status: string;
  template: boolean;
  lock?: string;
  maxmem: number;
}

export type VmConfig = Record<string, string | number>;
