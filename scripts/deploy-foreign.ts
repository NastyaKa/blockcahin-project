import { ContractFactory, JsonRpcProvider, parseEther } from "ethers";
import type { InterfaceAbi } from "ethers";
import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import solc from "solc";

type ChainADeployment = {
  network: string;
  chainId: number;
  rpcUrl: string;
  contractAddress: string;
  trustedRelayer: string;
};

const CHAIN_B_CHAIN_ID = 31_338;
const RELAYER_FUNDING = "1"; // ETH
const SOURCE_NAME = "contracts/CrossChainBridge.sol";
const OZ_IMPORT_PREFIX = "@openzeppelin/contracts/";
const OZ_COMPAT_DIR = "node_modules/openzeppelin-compat/";

async function loadJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

function collectSources(root: string): Record<string, { content: string }> {
  const sources: Record<string, { content: string }> = {};
  const queue = [SOURCE_NAME];
  const seen = new Set<string>();
  const importRegex = /import\s+(?:[^;]+\sfrom\s+)?["']([^"']+)["']\s*;/g;
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (seen.has(name)) continue;
    seen.add(name);
    const content = readFileSync(path.join(root, name), "utf8");
    sources[name] = { content };
    let match: RegExpExecArray | null;
    while ((match = importRegex.exec(content)) !== null) {
      const imported = match[1];
      const resolved = imported.startsWith(OZ_IMPORT_PREFIX)
        ? `${OZ_COMPAT_DIR}${imported.slice(OZ_IMPORT_PREFIX.length)}`
        : path.posix.normalize(path.posix.join(path.posix.dirname(name), imported));
      queue.push(resolved);
    }
  }
  return sources;
}

function compileForForeignChain(root: string): { abi: InterfaceAbi; bytecode: string } {
  const input = {
    language: "Solidity" as const,
    sources: collectSources(root),
    settings: {
      evmVersion: "paris",
      remappings: ["@openzeppelin/contracts/=node_modules/openzeppelin-compat/"],
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input))) as {
    errors?: Array<{ severity: string; message: string }>;
    contracts: Record<string, Record<string, { abi: unknown[]; evm: { bytecode: { object: string } } }>>;
  };

  const errors = output.errors?.filter((error) => error.severity === "error");
  if (errors !== undefined && errors.length > 0) {
    throw new Error(
      `Solidity compilation failed:\n${errors.map((error) => error.message).join("\n")}`,
    );
  }
  const contract = output.contracts[SOURCE_NAME].CrossChainBridge;
  return {
    abi: contract.abi as InterfaceAbi,
    bytecode: `0x${contract.evm.bytecode.object}`,
  };
}

async function main() {
  const root = process.cwd();
  const rpcUrlB = process.env.RELAYER_RPC_B ?? "http://127.0.0.1:8546";

  const chainA = await loadJson<ChainADeployment>(
    path.join(root, "deployments", "chainA.json"),
  );

  const relayerAddress = process.env.RELAYER_ADDRESS ?? chainA.trustedRelayer;
  if (!/^0x[0-9a-fA-F]{40}$/.test(relayerAddress)) {
    throw new Error(
      "Relayer address is missing — run `npm run deploy:a` first (it registers the " +
        "relayer in deployments/chainA.json), or set RELAYER_ADDRESS",
    );
  }

  const providerB = new JsonRpcProvider(rpcUrlB);
  const networkB = await providerB.getNetwork();
  if (networkB.chainId !== BigInt(CHAIN_B_CHAIN_ID)) {
    throw new Error(
      `Wrong chain at ${rpcUrlB}: expected ${CHAIN_B_CHAIN_ID}, got ${networkB.chainId} — ` +
        "start Chain B with npm run node:b:ganache",
    );
  }

  const deployer = await providerB.getSigner(0);
  const deployerAddress = await deployer.getAddress();

  console.log("Compiling CrossChainBridge (evmVersion paris, ganache-compatible)...");
  const { abi, bytecode } = compileForForeignChain(root);

  console.log("Deploying CrossChainBridge on the foreign Chain B...");
  const factory = new ContractFactory(abi, bytecode, deployer);
  const bridge = await factory.deploy(relayerAddress);
  await bridge.waitForDeployment();
  const contractAddress = await bridge.getAddress();
  const deploymentTransaction = bridge.deploymentTransaction();
  const receipt = await deploymentTransaction?.wait();

  const funding = await deployer.sendTransaction({
    to: relayerAddress,
    value: parseEther(RELAYER_FUNDING),
  });
  await funding.wait();

  const result = {
    network: "chainB",
    chainId: CHAIN_B_CHAIN_ID,
    rpcUrl: rpcUrlB,
    contractAddress,
    trustedRelayer: relayerAddress,
    deployer: deployerAddress,
    transactionHash: deploymentTransaction?.hash,
    blockNumber: receipt?.blockNumber,
  };

  const deploymentsDirectory = path.join(root, "deployments");
  await mkdir(deploymentsDirectory, { recursive: true });
  await writeFile(
    path.join(deploymentsDirectory, "chainB.json"),
    `${JSON.stringify(result, null, 2)}\n`,
  );

  console.log("\nchainB deployment complete (foreign chain)");
  console.log(`  chainId:          ${result.chainId}`);
  console.log(`  contract:         ${result.contractAddress}`);
  console.log(
    `  trusted relayer:  ${result.trustedRelayer} (relayer identity from Chain A)`,
  );
  console.log(`  relayer funded:   ${RELAYER_FUNDING} ETH on this chain`);
  console.log(`  deployer:         ${result.deployer}`);
  console.log(`  transaction:      ${result.transactionHash}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
