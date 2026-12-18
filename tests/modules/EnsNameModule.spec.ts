import 'mocha';
import sinon from 'sinon';
import { expect } from 'chai';
import { bindTestStubs, unbindTestStubs, loadDefaultTestConfig } from '../common.js';
import { ServiceManager } from '../../src/common/ServiceManager.js';
import { FaucetDatabase } from '../../src/db/FaucetDatabase.js';
import { ModuleManager } from '../../src/modules/ModuleManager.js';
import { SessionManager } from '../../src/session/SessionManager.js';
import { faucetConfig } from '../../src/config/FaucetConfig.js';
import { FaucetError } from '../../src/common/FaucetError.js';
import { FaucetLogLevel, FaucetProcess } from '../../src/common/FaucetProcess.js';
import { FaucetWebApi } from '../../src/webserv/FaucetWebApi.js';
import { IEnsNameConfig } from '../../src/modules/ensname/EnsNameConfig.js';
import { FakeProvider } from '../stubs/FakeProvider.js';
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, hexToBytes, namehash, parseAbi } from 'viem';
import { ENS_UNIVERSAL_RESOLVER } from '../../src/modules/ensname/EnsNameModule.js';

const universalResolverAbi = parseAbi([
  "function resolveWithGateways(bytes name, bytes data, string[] gateways) view returns (bytes, address)",
]);
const addrAbi = parseAbi(["function addr(bytes32 node) view returns (address)"]);

/** DNS wire-format name ("pk910.eth" -> 0x05706b393130036574680000) back to its dotted form. */
function decodeDnsName(hex: string): string {
  let bytes = hexToBytes(hex as `0x${string}`);
  let labels: string[] = [];
  for(let i = 0; i < bytes.length && bytes[i] !== 0; i += bytes[i] + 1)
    labels.push(new TextDecoder().decode(bytes.slice(i + 1, i + 1 + bytes[i])));
  return labels.join(".");
}

/**
 * Answers eth_call as a Universal Resolver at `resolverAddr` that knows the names in `records`.
 * Records every name it is asked to resolve in `requests`.
 */
function mockUniversalResolver(fakeProvider: FakeProvider, resolverAddr: string, records: {[name: string]: string}, requests: string[] = []) {
  fakeProvider.injectResponse("eth_call", (payload) => {
    let tx = payload.params[0];
    expect(tx.to.toLowerCase()).to.equal(resolverAddr.toLowerCase(), "call sent to unexpected universal resolver");
    let call = decodeFunctionData({ abi: universalResolverAbi, data: tx.data || tx.input });
    let name = decodeDnsName(call.args[0] as string);
    requests.push(name);
    let inner = decodeFunctionData({ abi: addrAbi, data: call.args[1] as `0x${string}` });
    expect(inner.args[0]).to.equal(namehash(name), "unexpected namehash in addr() call");
    let addr = records[name];
    let result = addr ? encodeFunctionResult({ abi: addrAbi, functionName: "addr", result: addr as `0x${string}` }) : "0x";
    return encodeAbiParameters(
      [{ type: "bytes" }, { type: "address" }],
      [result, "0x231b0ee14048e9dccd1d247744d114a4eb5e8e63"],
    );
  });
}


describe("Faucet module: ensname", () => {
  let globalStubs;
  let fakeProvider;

  beforeEach(async () => {
    globalStubs = bindTestStubs();
    fakeProvider = new FakeProvider();
    loadDefaultTestConfig();
    await ServiceManager.GetService(FaucetDatabase).initialize();
  });
  afterEach(async () => {
    let dbService = ServiceManager.GetService(FaucetDatabase);
    await ServiceManager.DisposeAllServices();
    await dbService.closeDatabase();
    await unbindTestStubs(globalStubs);
  });

  it("Check client config exports", async () => {
    faucetConfig.modules["ensname"] = {
      enabled: true,
      rpcHost: fakeProvider,
      universalResolver: null,
      required: true,
    } as IEnsNameConfig;
    fakeProvider.injectResponse("net_version", "5");
    await ServiceManager.GetService(ModuleManager).initialize();
    let clientConfig = ServiceManager.GetService(FaucetWebApi).onGetFaucetConfig();
    expect(!!clientConfig.modules['ensname']).to.equal(true, "no ensname config exported");
    expect(clientConfig.modules['ensname'].required).to.equal(true, "client config mismatch: required");
  });

  it("Start session with optional ENS name", async () => {
    faucetConfig.modules["ensname"] = {
      enabled: true,
      rpcHost: fakeProvider,
      universalResolver: null,
      required: false,
    } as IEnsNameConfig;
    fakeProvider.injectResponse("net_version", "5");
    let requests: string[] = [];
    mockUniversalResolver(fakeProvider, ENS_UNIVERSAL_RESOLVER, {
      "pk910.eth": "0x332e43696a505ef45b9319973785f837ce5267b9",
    }, requests);
    await ServiceManager.GetService(ModuleManager).initialize();
    let sessionManager = ServiceManager.GetService(SessionManager);
    let testSession = await sessionManager.createSession("::ffff:8.8.8.8", {
      addr: "pk910.eth",
    });
    expect(testSession.getSessionStatus()).to.equal("claimable", "unexpected session status");
    expect(testSession.getTargetAddr()).to.equal("0x332e43696a505ef45b9319973785f837ce5267b9", "unexpected session status");
    expect(requests).to.deep.equal(["pk910.eth"], "unexpected universal resolver requests");
  });

  it("Start session with DNS name", async () => {
    faucetConfig.modules["ensname"] = {
      enabled: true,
      rpcHost: fakeProvider,
      universalResolver: null,
      required: true,
    } as IEnsNameConfig;
    fakeProvider.injectResponse("net_version", "5");
    mockUniversalResolver(fakeProvider, ENS_UNIVERSAL_RESOLVER, {
      "sub.example.com": "0x0000000000000000000000000000000000001337",
    });
    await ServiceManager.GetService(ModuleManager).initialize();
    let sessionManager = ServiceManager.GetService(SessionManager);
    let testSession = await sessionManager.createSession("::ffff:8.8.8.8", {
      addr: "sub.example.com",
    });
    expect(testSession.getSessionStatus()).to.equal("claimable", "unexpected session status");
    expect(testSession.getTargetAddr()).to.equal("0x0000000000000000000000000000000000001337", "unexpected target address");
  });

  it("Start session with custom universal resolver address", async () => {
    const customResolver = "0x1111111111111111111111111111111111111111";
    faucetConfig.modules["ensname"] = {
      enabled: true,
      rpcHost: fakeProvider,
      universalResolver: customResolver,
      required: false,
    } as IEnsNameConfig;
    fakeProvider.injectResponse("net_version", "5");
    mockUniversalResolver(fakeProvider, customResolver, {
      "pk910.eth": "0x332e43696a505ef45b9319973785f837ce5267b9",
    });
    await ServiceManager.GetService(ModuleManager).initialize();
    let sessionManager = ServiceManager.GetService(SessionManager);
    let testSession = await sessionManager.createSession("::ffff:8.8.8.8", {
      addr: "pk910.eth",
    });
    expect(testSession.getTargetAddr()).to.equal("0x332e43696a505ef45b9319973785f837ce5267b9", "unexpected target address");
  });

  it("Warns about the removed ensAddr option", async () => {
    faucetConfig.modules["ensname"] = {
      enabled: true,
      rpcHost: fakeProvider,
      universalResolver: null,
      required: false,
      ensAddr: "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e",
    } as IEnsNameConfig & { ensAddr: string };
    fakeProvider.injectResponse("net_version", "5");
    let emitLog = sinon.spy(ServiceManager.GetService(FaucetProcess), "emitLog");
    await ServiceManager.GetService(ModuleManager).initialize();
    let warned = emitLog.getCalls().some((call) => call.args[0] === FaucetLogLevel.WARNING && String(call.args[1]).includes("ensAddr"));
    expect(warned).to.equal(true, "no warning for ensAddr");
  });

  it("Start session without required ENS name", async () => {
    faucetConfig.modules["ensname"] = {
      enabled: true,
      rpcHost: fakeProvider,
      universalResolver: null,
      required: true,
    } as IEnsNameConfig;
    fakeProvider.injectResponse("net_version", "5");
    await ServiceManager.GetService(ModuleManager).initialize();
    let sessionManager = ServiceManager.GetService(SessionManager);
    let error: FaucetError | null = null;
    try {
      await sessionManager.createSession("::ffff:8.8.8.8", {
        addr: "0x0000000000000000000000000000000000001337",
      });
    } catch(ex) {
      error = ex;
    }
    expect(error).to.not.equal(null, "no exception thrown");
    expect(error instanceof FaucetError).to.equal(true, "unexpected error type");
    expect(error?.getCode()).to.equal("REQUIRE_ENSNAME", "unexpected error code");
  });

  it("Start session with invalid ENS name", async () => {
    faucetConfig.modules["ensname"] = {
      enabled: true,
      rpcHost: fakeProvider,
      universalResolver: null,
      required: true,
    } as IEnsNameConfig;
    fakeProvider.injectResponse("net_version", "5");
    mockUniversalResolver(fakeProvider, ENS_UNIVERSAL_RESOLVER, {});
    await ServiceManager.GetService(ModuleManager).initialize();
    let sessionManager = ServiceManager.GetService(SessionManager);
    let error: FaucetError | null = null;
    try {
      await sessionManager.createSession("::ffff:8.8.8.8", {
        addr: "test.eth",
      });
    } catch(ex) {
      error = ex;
    }
    expect(error).to.not.equal(null, "no exception thrown");
    expect(error instanceof FaucetError).to.equal(true, "unexpected error type");
    expect(error?.getCode()).to.equal("INVALID_ENSNAME", "unexpected error code");
  });


});