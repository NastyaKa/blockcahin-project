import {
  Contract,
  Interface,
  JsonRpcProvider,
  getBytes,
  toUtf8Bytes,
  toUtf8String,
} from "ethers";
import type { InterfaceAbi, LogDescription } from "ethers";
import { readFile } from "node:fs/promises";
import path from "node:path";

type Deployment = {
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

async function main() {
  const root = process.cwd();
  const [chainA, chainB, artifact] = await Promise.all([
    loadJson<Deployment>(path.join(root, "deployments", "chainA.json")),
    loadJson<Deployment>(path.join(root, "deployments", "chainB.json")),
    loadJson<{ abi: InterfaceAbi }>(
      path.join(root, "artifacts", "contracts", "CrossChainBridge.sol", "CrossChainBridge.json"),
    ),
  ]);

  const providerA = new JsonRpcProvider(chainA.rpcUrl);
  const providerB = new JsonRpcProvider(chainB.rpcUrl);
  const sender = await providerA.getSigner(3);
  const relayer = await providerA.getSigner(1);
  const submitter = await providerB.getSigner(4);
  const bridgeA = new Contract(chainA.contractAddress, artifact.abi, sender);
  const bridgeB = new Contract(chainB.contractAddress, artifact.abi, submitter);

  const payload = toUtf8Bytes(`Hello Chain B! ${new Date().toISOString()}`);
  const sentTransaction = await bridgeA.sendMessage(
    chainB.chainId,
    chainB.contractAddress,
    payload,
  );
  const sentReceipt = await sentTransaction.wait();

  const contractInterface = new Interface(artifact.abi);
  const sentEvent = sentReceipt.logs
    .map((log: { topics: readonly string[]; data: string }) => {
      try {
        return contractInterface.parseLog({ topics: log.topics, data: log.data });
      } catch {
        return null;
      }
    })
    .find((event: LogDescription | null) => event?.name === "MessageSent");

  if (!sentEvent) throw new Error("MessageSent event was not found");

  const { messageId, sourceChainId, sourceBridge, sender: sourceSender, nonce } = sentEvent.args;
  const signature = await relayer.signMessage(getBytes(messageId));

  console.log("\n1. Message emitted on Chain A");
  console.log(`   messageId: ${messageId}`);
  console.log(`   payload:   ${toUtf8String(payload)}`);
  console.log(`   tx:        ${sentTransaction.hash}`);

  const receiveArguments = [
    sourceChainId,
    sourceBridge,
    sourceSender,
    nonce,
    payload,
    signature,
  ] as const;
  const receivedTransaction = await bridgeB.receiveMessage(...receiveArguments);
  await receivedTransaction.wait();

  console.log("\n2. Signed message accepted on Chain B");
  console.log(`   processed: ${await bridgeB.processedMessages(messageId)}`);
  console.log(`   tx:        ${receivedTransaction.hash}`);

  console.log("\n3. Replaying the exact same message");
  try {
    const replayTransaction = await bridgeB.receiveMessage(...receiveArguments);
    await replayTransaction.wait();
    throw new Error("Replay unexpectedly succeeded");
  } catch (error) {
    const message = errorText(error);
    if (!message.includes("Already processed")) throw error;
    console.log("   PASS: transaction reverted with 'Already processed'");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
