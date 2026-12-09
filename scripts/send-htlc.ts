import {
  Contract,
  Interface,
  JsonRpcProvider,
  hexlify,
  keccak256,
  toUtf8Bytes,
} from "ethers";
import type { InterfaceAbi, LogDescription } from "ethers";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

type Deployment = {
  network: string;
  chainId: number;
  rpcUrl: string;
  contractAddress: string;
};

type Options = {
  src: string;
  dst: string;
  from: number;
  ttl: number;
  text?: string;
};

function parseArgs(argv: string[]): Options {
  const options: Options = { src: "chainA", dst: "chainB", from: 3, ttl: 300 };
  const rest = [...argv];
  while (rest.length > 0) {
    const argument = rest.shift() as string;
    if (argument === "--src" || argument === "--dst" || argument === "--from" || argument === "--ttl") {
      const value = rest.shift();
      if (value === undefined) throw new Error(`${argument} requires a value`);
      if (argument === "--src") options.src = value;
      if (argument === "--dst") options.dst = value;
      if (argument === "--from") options.from = Number(value);
      if (argument === "--ttl") options.ttl = Number(value);
    } else if (argument.startsWith("--")) {
      throw new Error(`Unknown option ${argument}`);
    } else if (options.text === undefined) {
      options.text = argument;
    } else {
      throw new Error(`Unexpected argument ${argument}`);
    }
  }
  if (!Number.isSafeInteger(options.from) || options.from < 0) {
    throw new Error("--from must be a non-negative account index");
  }
  if (!Number.isSafeInteger(options.ttl) || options.ttl < 30) {
    throw new Error("--ttl must be at least 30 seconds");
  }
  return options;
}

async function loadJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.src === options.dst) throw new Error("Source and destination must differ");
  const root = process.cwd();
  const [source, destination, artifact] = await Promise.all([
    loadJson<Deployment>(path.join(root, "deployments", `${options.src}.json`)),
    loadJson<Deployment>(path.join(root, "deployments", `${options.dst}.json`)),
    loadJson<{ abi: InterfaceAbi }>(
      path.join(root, "artifacts", "contracts", "CrossChainBridge.sol", "CrossChainBridge.json"),
    ),
  ]);

  const sourceProvider = new JsonRpcProvider(source.rpcUrl);
  const destinationProvider = new JsonRpcProvider(destination.rpcUrl);
  const [sourceBlock, destinationBlock] = await Promise.all([
    sourceProvider.getBlock("latest"),
    destinationProvider.getBlock("latest"),
  ]);
  const timelock = BigInt(
    Math.max(sourceBlock?.timestamp ?? 0, destinationBlock?.timestamp ?? 0) + options.ttl,
  );
  const secret = hexlify(randomBytes(32));
  const hashlock = keccak256(secret);
  const payload = toUtf8Bytes(
    options.text ?? `Hash-locked ${options.src} → ${options.dst} ${new Date().toISOString()}`,
  );

  const sender = await sourceProvider.getSigner(options.from);
  const sourceBridge = new Contract(source.contractAddress, artifact.abi, sender);
  const sent = await sourceBridge.sendHashLockedMessage(
    destination.chainId,
    destination.contractAddress,
    payload,
    hashlock,
    timelock,
  );
  const receipt = await sent.wait();
  const contractInterface = new Interface(artifact.abi);
  const event = receipt.logs
    .map((log: { topics: readonly string[]; data: string }) => {
      try {
        return contractInterface.parseLog({ topics: log.topics, data: log.data });
      } catch {
        return null;
      }
    })
    .find((item: LogDescription | null) => item?.name === "HashLockedMessageSent");
  if (!event) throw new Error("HashLockedMessageSent event was not found");
  const messageId: string = event.args.messageId;

  console.log(`[${source.network}] HashLockedMessageSent`);
  console.log(`  route:     ${source.network} → ${destination.network}`);
  console.log(`  messageId: ${messageId}`);
  console.log(`  hashlock:  ${hashlock}`);
  console.log(`  timelock:  ${timelock}`);
  console.log("Waiting for the relayer to create the pending message...");

  const destinationReader = new Contract(destination.contractAddress, artifact.abi, destinationProvider);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await destinationReader.processedMessages(messageId)) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!(await destinationReader.processedMessages(messageId))) {
    throw new Error("The relayer did not deliver the hash-locked message within 60 seconds");
  }
  if (await destinationReader.deliveredMessages(messageId)) {
    throw new Error("Hash-locked message was delivered before the secret was revealed");
  }
  console.log(`[${destination.network}] pending=true, delivered=false`);

  const claimer = await destinationProvider.getSigner(0);
  const destinationBridge = destinationReader.connect(claimer) as Contract;
  const claimed = await destinationBridge.claimHashLockedMessage(messageId, secret);
  await claimed.wait();
  console.log(`[${destination.network}] secret revealed, delivered=true`);
  console.log(`  secret:    ${secret}`);
  console.log(`  tx:        ${claimed.hash}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
