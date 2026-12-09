import {
  Contract,
  Interface,
  JsonRpcProvider,
  Wallet,
  getBytes,
  toUtf8Bytes,
  toUtf8String,
} from "ethers";
import type { InterfaceAbi, LogDescription } from "ethers";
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

async function checkRoute(
  source: Deployment,
  destination: Deployment,
  artifact: { abi: InterfaceAbi },
  relayer: Wallet,
) {
  const sourceProvider = new JsonRpcProvider(source.rpcUrl);
  const destinationProvider = new JsonRpcProvider(destination.rpcUrl);
  const sender = await sourceProvider.getSigner(3);
  const submitter = await destinationProvider.getSigner(4);
  const sourceBridge = new Contract(source.contractAddress, artifact.abi, sender);
  const destinationBridge = new Contract(destination.contractAddress, artifact.abi, submitter);
  const payload = toUtf8Bytes(
    `Replay check ${source.network} -> ${destination.network} ${new Date().toISOString()}`,
  );

  const sent = await sourceBridge.sendMessage(
    destination.chainId,
    destination.contractAddress,
    payload,
  );
  const sentReceipt = await sent.wait();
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

  const { messageId, sourceChainId, sourceBridge: bridge, sender: sourceSender, nonce } =
    sentEvent.args;
  const signature = await relayer.signMessage(getBytes(messageId));
  const receiveArguments = [
    sourceChainId,
    bridge,
    sourceSender,
    nonce,
    payload,
    signature,
  ] as const;
  const received = await destinationBridge.receiveMessage(...receiveArguments);
  await received.wait();

  console.log(`\n${source.network} → ${destination.network}`);
  console.log(`  messageId: ${messageId}`);
  console.log(`  payload:   ${toUtf8String(payload)}`);
  try {
    const replayed = await destinationBridge.receiveMessage(...receiveArguments);
    await replayed.wait();
    throw new Error("Replay unexpectedly succeeded");
  } catch (error) {
    const message = errorText(error);
    if (!message.includes("Already processed")) throw error;
    console.log("  PASS: replay reverted with 'Already processed'");
  }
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
  const relayer = new Wallet(
    process.env.RELAYER_PRIVATE_KEY ??
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  );
  await checkRoute(chainA, chainB, artifact, relayer);
  await checkRoute(chainB, chainA, artifact, relayer);
}

main().catch((error) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
