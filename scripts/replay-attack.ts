import { Contract, JsonRpcProvider } from "ethers";
import type { EventLog, InterfaceAbi } from "ethers";
import { readFile } from "node:fs/promises";
import path from "node:path";

type Deployment = {
  network: string;
  chainId: number;
  rpcUrl: string;
  contractAddress: string;
};

async function loadJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function mentionsAlreadyProcessed(error: unknown): boolean {
  const info = (error as { info?: { revert?: { args?: unknown[] } } })?.info;
  const revertArgs = info?.revert?.args;
  return (
    errorText(error).includes("Already processed") ||
    (Array.isArray(revertArgs) &&
      revertArgs.some((value) => String(value) === "Already processed"))
  );
}

function revertedOnChain(error: unknown): boolean {
  const receipt = (error as { receipt?: { status?: number } })?.receipt;
  return receipt?.status === 0;
}

async function main() {
  const root = process.cwd();
  const destinationName = process.argv[2] ?? "chainB";
  if (!/^[a-zA-Z0-9_-]+$/.test(destinationName)) {
    throw new Error("Destination must be a deployment name, for example chainA or chainB");
  }
  const [destination, artifact] = await Promise.all([
    loadJson<Deployment>(path.join(root, "deployments", `${destinationName}.json`)),
    loadJson<{ abi: InterfaceAbi }>(
      path.join(
        root,
        "artifacts",
        "contracts",
        "CrossChainBridge.sol",
        "CrossChainBridge.json",
      ),
    ),
  ]);

  const provider = new JsonRpcProvider(destination.rpcUrl);
  const bridge = new Contract(destination.contractAddress, artifact.abi, provider);

  const received = (await bridge.queryFilter("MessageReceived")) as EventLog[];
  const last = received.at(-1);
  if (last === undefined) {
    throw new Error(
      `No delivered messages on ${destinationName} yet — send a message to it first`,
    );
  }

  const raw = (await provider.send("eth_getTransactionByHash", [
    last.transactionHash,
  ])) as { data?: string; input?: string } | null;
  if (raw === null) {
    throw new Error(`Transaction ${last.transactionHash} not found on ${destinationName}`);
  }
  const originalData = raw.data && raw.data !== "0x" ? raw.data : raw.input;
  if (originalData === undefined || originalData === "0x") {
    throw new Error(
      `Could not read the calldata of ${last.transactionHash} on ${destinationName}`,
    );
  }

  const attacker = await provider.getSigner(5);
  console.log(`Replaying the last receiveMessage transaction on ${destinationName}`);
  console.log(`  original tx: ${last.transactionHash}`);
  console.log(`  messageId:  ${last.args.messageId}`);
  console.log(`  attacker:   ${await attacker.getAddress()}`);

  try {
    const replayed = await attacker.sendTransaction({
      to: destination.contractAddress,
      data: originalData,
      gasLimit: 300_000,
    });
    const receipt = await replayed.wait();
    if (receipt === null || receipt.status === 1) {
      throw new Error("Replay unexpectedly succeeded — replay protection is broken");
    }
    console.log(
      "PASS: transaction reverted on-chain (status 0) — replay rejected",
    );
  } catch (error) {
    if (mentionsAlreadyProcessed(error)) {
      console.log("PASS: transaction reverted with 'Already processed'");
    } else if (revertedOnChain(error)) {
      console.log(
        "PASS: transaction reverted on-chain (status 0) — replay rejected",
      );
    } else {
      throw error;
    }
  }
}

main().catch((error) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
