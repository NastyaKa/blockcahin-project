import { ContractFactory, JsonRpcProvider } from "ethers";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

type LocalNetwork = "chainA" | "chainB";

const networks = {
  chainA: { chainId: 31_337, rpcUrl: "http://127.0.0.1:8545", deployerIndex: 0 },
  chainB: { chainId: 31_338, rpcUrl: "http://127.0.0.1:8546", deployerIndex: 2 },
} as const;

async function main() {
  const networkName = process.argv[2] as LocalNetwork | undefined;
  if (networkName !== "chainA" && networkName !== "chainB") {
    throw new Error("Usage: npm run deploy:a OR npm run deploy:b");
  }

  const config = networks[networkName];
  const provider = new JsonRpcProvider(config.rpcUrl);
  const actualNetwork = await provider.getNetwork();
  if (actualNetwork.chainId !== BigInt(config.chainId)) {
    throw new Error(
      `Wrong chain at ${config.rpcUrl}: expected ${config.chainId}, got ${actualNetwork.chainId}`,
    );
  }

  const deployer = await provider.getSigner(config.deployerIndex);
  const trustedRelayer = await provider.getSigner(1);
  const deployerAddress = await deployer.getAddress();
  const relayerAddress = await trustedRelayer.getAddress();

  const artifactPath = path.join(
    process.cwd(),
    "artifacts",
    "contracts",
    "CrossChainBridge.sol",
    "CrossChainBridge.json",
  );
  const artifact = JSON.parse(await readFile(artifactPath, "utf8"));

  const factory = new ContractFactory(artifact.abi, artifact.bytecode, deployer);
  const bridge = await factory.deploy(relayerAddress);
  await bridge.waitForDeployment();

  const deploymentTransaction = bridge.deploymentTransaction();
  const receipt = await deploymentTransaction?.wait();
  const address = await bridge.getAddress();
  const result = {
    network: networkName,
    chainId: config.chainId,
    rpcUrl: config.rpcUrl,
    contractAddress: address,
    trustedRelayer: relayerAddress,
    deployer: deployerAddress,
    transactionHash: deploymentTransaction?.hash,
    blockNumber: receipt?.blockNumber,
  };

  const deploymentsDirectory = path.join(process.cwd(), "deployments");
  await mkdir(deploymentsDirectory, { recursive: true });
  await writeFile(
    path.join(deploymentsDirectory, `${networkName}.json`),
    `${JSON.stringify(result, null, 2)}\n`,
  );

  console.log(`\n${networkName} deployment complete`);
  console.log(`  chainId:          ${result.chainId}`);
  console.log(`  contract:         ${result.contractAddress}`);
  console.log(`  trusted relayer:  ${result.trustedRelayer}`);
  console.log(`  deployer:         ${result.deployer}`);
  console.log(`  transaction:      ${result.transactionHash}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
