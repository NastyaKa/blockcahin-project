import {
  Contract,
  JsonRpcProvider,
  Wallet,
  getBytes,
  hexlify,
  toUtf8String,
} from "ethers";
import type { ContractEventPayload, EventLog, InterfaceAbi } from "ethers";
import { readFile } from "node:fs/promises";
import path from "node:path";

type Deployment = {
  network: string;
  chainId: number;
  rpcUrl: string;
  contractAddress: string;
  trustedRelayer: string;
};

type BaseRelayTask = {
  messageId: string;
  sourceChainId: bigint;
  destinationChainId: bigint;
  sourceBridge: string;
  destinationBridge: string;
  sender: string;
  nonce: bigint;
  payload: string;
  sourceTransactionHash: string;
};

type RelayTask =
  | (BaseRelayTask & { kind: "plain" })
  | (BaseRelayTask & {
      kind: "hash-locked";
      hashlock: string;
      timelock: bigint;
    });

type ChainContext = {
  name: string;
  deployment: Deployment;
  provider: JsonRpcProvider;
  chainId: bigint;
  bridge: Contract;
  submitBridge: Contract;
};

async function loadJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function describePayload(payload: string): string {
  try {
    return `"${toUtf8String(payload)}"`;
  } catch {
    return hexlify(payload);
  }
}

function shortId(messageId: string): string {
  return `${messageId.slice(0, 10)}..${messageId.slice(-4)}`;
}

function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function plainTask(event: EventLog): RelayTask {
  return {
    kind: "plain",
    messageId: event.args.messageId,
    sourceChainId: event.args.sourceChainId,
    destinationChainId: event.args.destinationChainId,
    sourceBridge: event.args.sourceBridge,
    destinationBridge: event.args.destinationBridge,
    sender: event.args.sender,
    nonce: event.args.nonce,
    payload: event.args.payload,
    sourceTransactionHash: event.transactionHash,
  };
}

function hashLockedTask(event: EventLog): RelayTask {
  return {
    kind: "hash-locked",
    messageId: event.args.messageId,
    sourceChainId: event.args.sourceChainId,
    destinationChainId: event.args.destinationChainId,
    sourceBridge: event.args.sourceBridge,
    destinationBridge: event.args.destinationBridge,
    sender: event.args.sender,
    nonce: event.args.nonce,
    payload: event.args.payload,
    hashlock: event.args.hashlock,
    timelock: event.args.timelock,
    sourceTransactionHash: event.transactionHash,
  };
}

async function main() {
  try {
    process.loadEnvFile();
  } catch {
    // .env is optional
  }

  const root = process.cwd();
  const [deploymentA, deploymentB, artifact] = await Promise.all([
    loadJson<Deployment>(path.join(root, "deployments", "chainA.json")),
    loadJson<Deployment>(path.join(root, "deployments", "chainB.json")),
    loadJson<{ abi: InterfaceAbi }>(
      path.join(root, "artifacts", "contracts", "CrossChainBridge.sol", "CrossChainBridge.json"),
    ),
  ]);

  deploymentA.rpcUrl = process.env.RELAYER_RPC_A ?? deploymentA.rpcUrl;
  deploymentB.rpcUrl = process.env.RELAYER_RPC_B ?? deploymentB.rpcUrl;
  deploymentA.contractAddress = process.env.RELAYER_BRIDGE_A ?? deploymentA.contractAddress;
  deploymentB.contractAddress = process.env.RELAYER_BRIDGE_B ?? deploymentB.contractAddress;

  const providerA = new JsonRpcProvider(deploymentA.rpcUrl);
  const providerB = new JsonRpcProvider(deploymentB.rpcUrl);
  providerA.pollingInterval = 1_000;
  providerB.pollingInterval = 1_000;

  const relayerKey =
    process.env.RELAYER_PRIVATE_KEY ??
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
  const relayer = new Wallet(relayerKey);
  const relayerAddress = relayer.address;

  const [networkA, networkB, codeA, codeB] = await Promise.all([
    providerA.getNetwork(),
    providerB.getNetwork(),
    providerA.getCode(deploymentA.contractAddress),
    providerB.getCode(deploymentB.contractAddress),
  ]);
  if (codeA === "0x") throw new Error(`No contract at ${deploymentA.contractAddress} on Chain A`);
  if (codeB === "0x") throw new Error(`No contract at ${deploymentB.contractAddress} on Chain B`);

  const chainA: ChainContext = {
    name: "Chain A",
    deployment: deploymentA,
    provider: providerA,
    chainId: networkA.chainId,
    bridge: new Contract(deploymentA.contractAddress, artifact.abi, providerA),
    submitBridge: new Contract(deploymentA.contractAddress, artifact.abi, relayer.connect(providerA)),
  };
  const chainB: ChainContext = {
    name: "Chain B",
    deployment: deploymentB,
    provider: providerB,
    chainId: networkB.chainId,
    bridge: new Contract(deploymentB.contractAddress, artifact.abi, providerB),
    submitBridge: new Contract(deploymentB.contractAddress, artifact.abi, relayer.connect(providerB)),
  };

  const [trustedA, trustedB, balanceA, balanceB] = await Promise.all([
    chainA.bridge.trustedRelayer() as Promise<string>,
    chainB.bridge.trustedRelayer() as Promise<string>,
    providerA.getBalance(relayerAddress),
    providerB.getBalance(relayerAddress),
  ]);
  for (const [chain, trusted] of [[chainA, trustedA], [chainB, trustedB]] as const) {
    if (!sameAddress(trusted, relayerAddress)) {
      throw new Error(`${relayerAddress} is not trusted by ${chain.name} bridge (${trusted})`);
    }
  }

  console.log("Bidirectional relayer started");
  console.log(`  Chain A  rpc ${deploymentA.rpcUrl}  chainId ${chainA.chainId}  bridge ${deploymentA.contractAddress}`);
  console.log(`  Chain B  rpc ${deploymentB.rpcUrl}  chainId ${chainB.chainId}  bridge ${deploymentB.contractAddress}`);
  console.log(`  Relayer  ${relayerAddress} (trusted on both chains)`);
  if (balanceA === 0n || balanceB === 0n) {
    console.warn(
      `  Warning: relayer balance is zero on ${[
        balanceA === 0n ? "Chain A" : "",
        balanceB === 0n ? "Chain B" : "",
      ].filter(Boolean).join(" and ")}`,
    );
  }
  console.log("Listening in both directions: Chain A ↔ Chain B");

  let relayedCount = 0;

  function createDirection(source: ChainContext, destination: ChainContext) {
    let queue: Promise<unknown> = Promise.resolve();

    async function relay(task: RelayTask): Promise<void> {
      if (
        task.sourceChainId !== source.chainId ||
        !sameAddress(task.sourceBridge, source.deployment.contractAddress)
      ) {
        console.log(`  [skip] ${shortId(task.messageId)} has an invalid source route`);
        return;
      }
      if (
        task.destinationChainId !== destination.chainId ||
        !sameAddress(task.destinationBridge, destination.deployment.contractAddress)
      ) {
        console.log(`  [skip] ${shortId(task.messageId)} is not addressed to ${destination.name}`);
        return;
      }
      if (await destination.bridge.processedMessages(task.messageId)) {
        console.log(`  [skip] ${shortId(task.messageId)} is already processed on ${destination.name}`);
        return;
      }

      console.log(
        `  [${source.name}] ${task.kind === "plain" ? "MessageSent" : "HashLockedMessageSent"} ` +
          `${shortId(task.messageId)} nonce=${task.nonce} payload=${describePayload(task.payload)} ` +
          `tx=${task.sourceTransactionHash}`,
      );
      const signature = await relayer.signMessage(getBytes(task.messageId));
      const transaction =
        task.kind === "plain"
          ? await destination.submitBridge.receiveMessage(
              task.sourceChainId,
              task.sourceBridge,
              task.sender,
              task.nonce,
              task.payload,
              signature,
            )
          : await destination.submitBridge.receiveHashLockedMessage(
              task.sourceChainId,
              task.sourceBridge,
              task.sender,
              task.nonce,
              task.payload,
              task.hashlock,
              task.timelock,
              signature,
            );
      const receipt = await transaction.wait();
      console.log(
        `  [${destination.name}] ${task.kind === "plain" ? "MessageReceived" : "HashLockedMessagePending"} ` +
          `${shortId(task.messageId)} tx=${transaction.hash} block=${receipt?.blockNumber ?? "?"}`,
      );
      relayedCount += 1;
    }

    function enqueue(task: RelayTask): void {
      queue = queue.then(async () => {
        try {
          await relay(task);
        } catch (error) {
          console.error(
            `  [error] ${source.name} → ${destination.name} ${shortId(task.messageId)}: ${errorText(error)}`,
          );
        }
      });
    }

    async function start(): Promise<void> {
      source.bridge.on(
        "MessageSent",
        (
          messageId: string,
          sourceChainId: bigint,
          destinationChainId: bigint,
          sourceBridge: string,
          destinationBridge: string,
          sender: string,
          nonce: bigint,
          payload: string,
          event: ContractEventPayload,
        ) => {
          enqueue({
            kind: "plain",
            messageId,
            sourceChainId,
            destinationChainId,
            sourceBridge,
            destinationBridge,
            sender,
            nonce,
            payload,
            sourceTransactionHash: event.log.transactionHash,
          });
        },
      );
      source.bridge.on(
        "HashLockedMessageSent",
        (
          messageId: string,
          sourceChainId: bigint,
          destinationChainId: bigint,
          sourceBridge: string,
          destinationBridge: string,
          sender: string,
          nonce: bigint,
          hashlock: string,
          timelock: bigint,
          payload: string,
          event: ContractEventPayload,
        ) => {
          enqueue({
            kind: "hash-locked",
            messageId,
            sourceChainId,
            destinationChainId,
            sourceBridge,
            destinationBridge,
            sender,
            nonce,
            payload,
            hashlock,
            timelock,
            sourceTransactionHash: event.log.transactionHash,
          });
        },
      );

      const [plainEvents, lockedEvents] = await Promise.all([
        source.bridge.queryFilter("MessageSent") as Promise<EventLog[]>,
        source.bridge.queryFilter("HashLockedMessageSent") as Promise<EventLog[]>,
      ]);
      const backlog = [
        ...plainEvents.map((event) => ({ event, task: plainTask(event) })),
        ...lockedEvents.map((event) => ({ event, task: hashLockedTask(event) })),
      ].sort(
        (left, right) =>
          left.event.blockNumber - right.event.blockNumber || left.event.index - right.event.index,
      );
      if (backlog.length > 0) {
        console.log(`Backlog ${source.name} → ${destination.name}: ${backlog.length} event(s)`);
      }
      for (const item of backlog) enqueue(item.task);
      await queue;
    }

    return { start };
  }

  const aToB = createDirection(chainA, chainB);
  const bToA = createDirection(chainB, chainA);
  await Promise.all([aToB.start(), bToA.start()]);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, async () => {
      await Promise.all([chainA.bridge.removeAllListeners(), chainB.bridge.removeAllListeners()]);
      console.log(`\nRelayer stopped (${relayedCount} message(s) relayed)`);
      process.exit(0);
    });
  }
}

main().catch((error) => {
  console.error(errorText(error));
  console.error(
    "\nHint: start both nodes and deploy the bridge to both networks before starting the relayer.",
  );
  process.exitCode = 1;
});
