import { FaucetSession } from "../../session/FaucetSession.js";
import { BaseModule } from "../BaseModule.js";
import { ModuleHookAction } from "../ModuleManager.js";
import { defaultConfig, IEnsNameConfig } from './EnsNameConfig.js';
import { FaucetError } from '../../common/FaucetError.js';
import { FaucetLogLevel, FaucetProcess } from '../../common/FaucetProcess.js';
import { ServiceManager } from '../../common/ServiceManager.js';
import { EthRpcClient, rpcErrorString } from '../../eth/rpc/index.js';

// ENS Universal Resolver (mainnet)
export const ENS_UNIVERSAL_RESOLVER = "0xeeeeeeee14d718c2b47d9923deab1335e144eeee";
const ZERO_ADDRESS = /^0x0{40}$/i;
const HEX_ADDRESS = /^0x[0-9a-f]{40}$/i;

export class EnsNameModule extends BaseModule<IEnsNameConfig> {
  protected readonly moduleDefaultConfig = defaultConfig;
  private client: EthRpcClient;

  protected override startModule(): Promise<void> {
    this.initEnsResolver();
    this.moduleManager.addActionHook(
      this, ModuleHookAction.ClientConfig, 1, "ens config", 
      async (clientConfig: any) => {
        clientConfig[this.moduleName] = {
          required: !!this.moduleConfig.required,
        };
      }
    );
    this.moduleManager.addActionHook(this, ModuleHookAction.SessionStart, 3, "resolve ens name", (session: FaucetSession, userInput: any) => this.processSessionStart(session, userInput));
    return Promise.resolve();
  }

  protected override stopModule(): Promise<void> {
    this.client?.dispose();
    this.client = null;
    return Promise.resolve();
  }

  protected override onConfigReload(): void {
    this.client?.dispose();
    this.initEnsResolver();
  }

  private initEnsResolver() {
    this.client = EthRpcClient.fromRpcHost(this.moduleConfig.rpcHost);
    if("ensAddr" in this.moduleConfig && this.moduleConfig.ensAddr)
      ServiceManager.GetService(FaucetProcess).emitLog(FaucetLogLevel.WARNING, "ensname: 'ensAddr' is no longer supported and will be ignored. Names are resolved through the ENS Universal Resolver (set 'universalResolver' to override its address).");
  }

  /**
   * The address a name points to, lower-cased, or null when it points nowhere.
   * Resolution goes through the ENS Universal Resolver, which handles wildcard, offchain (CCIP-read)
   * and DNS names as well as regular onchain names.
   */
  public async resolveName(name: string): Promise<string | null> {
    let addr = await this.client.getEnsAddress(name, this.moduleConfig.universalResolver || ENS_UNIVERSAL_RESOLVER);
    return addr && !ZERO_ADDRESS.test(addr) ? addr.toLowerCase() : null;
  }

  private async processSessionStart(session: FaucetSession, userInput: any): Promise<void> {
    let targetAddr: string = userInput.addr;
    let isEnsName = false;
    if(typeof targetAddr === "string" && isEnsNameInput(targetAddr)) {
      let resolved: string | null;
      try {
        resolved = await this.resolveName(targetAddr);
      } catch(ex) {
        throw new FaucetError("INVALID_ENSNAME", "Could not resolve ENS Name '" + targetAddr + "': " + rpcErrorString(ex));
      }
      if(!resolved)
        throw new FaucetError("INVALID_ENSNAME", "Could not resolve ENS Name '" + targetAddr + "': name has no address");
      session.setTargetAddr(resolved);
      isEnsName = true;
    }

    if(this.moduleConfig.required && !isEnsName) {
      throw new FaucetError("REQUIRE_ENSNAME", "Only ENS Names allowed.");
    }
  }

}

/** Anything that looks like a dotted name (not a hex address) is treated as an ENS name, so DNS names (e.g. "example.com") resolve too. */
function isEnsNameInput(input: string): boolean {
  return input.length <= 256 && !HEX_ADDRESS.test(input) && /^[^\s./\\]+(\.[^\s./\\]+)+$/u.test(input);
}
