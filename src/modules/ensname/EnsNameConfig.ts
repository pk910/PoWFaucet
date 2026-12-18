import { IBaseModuleConfig } from "../BaseModule.js";

export interface IEnsNameConfig extends IBaseModuleConfig {
  rpcHost: string; // ETH execution layer RPC host for ENS resolver
  universalResolver: string | null; // ENS Universal Resolver address override; null = mainnet Universal Resolver
  required: boolean;
}

export const defaultConfig: IEnsNameConfig = {
  enabled: false,
  rpcHost: null,
  universalResolver: null,
  required: false,
}
