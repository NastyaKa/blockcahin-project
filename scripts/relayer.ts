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

type RelayTask = {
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

function taskFromEventLog(event: EventLog): RelayTask {
  return {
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

async function main() {
  try {
    process.loadEnvFile();
  } catch {
    // .env is optional
  }

  const root = process.cwd();
  const [chainA, chainB, artifact] = await Promise.all([
    loadJson<Deployment>(path.join(root, "deployments", "chainA.json")),
    loadJson<Deployment>(path.join(root, "deployments", "chainB.json")),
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

  const rpcUrlA = process.env.RELAYER_RPC_A ?? chainA.rpcUrl;
  const rpcUrlB = process.env.RELAYER_RPC_B ?? chainB.rpcUrl;
  const bridgeAddressA = process.env.RELAYER_BRIDGE_A ?? chainA.contractAddress;
  const bridgeAddressB = process.env.RELAYER_BRIDGE_B ?? chainB.contractAddress;

  const providerA = new JsonRpcProvider(rpcUrlA);
  const providerB = new JsonRpcProvider(rpcUrlB);
  providerA.pollingInterval = 1_000;

  const relayerKey =
    process.env.RELAYER_PRIVATE_KEY ??
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
  const relayer = new Wallet(relayerKey);
  const relayerAddress = relayer.address;
  const submitter = relayer.connect(providerB);

  const bridgeA = new Contract(bridgeAddressA, artifact.abi, providerA);
  const bridgeB = new Contract(bridgeAddressB, artifact.abi, submitter);

  const [networkA, networkB, codeA, codeB] = await Promise.all([
    providerA.getNetwork(),
    providerB.getNetwork(),
    providerA.getCode(bridgeAddressA),
    providerB.getCode(bridgeAddressB),
  ]);

  if (codeA === "0x") {
    throw new Error(
      `No contract at ${bridgeAddressA} on Chain A (${rpcUrlA}) — run npm run deploy:a`,
    );
  }
  if (codeB === "0x") {
    throw new Error(
      `No contract at ${bridgeAddressB} on Chain B (${rpcUrlB}) — run npm run deploy:b`,
    );
  }

  const trustedB = (await bridgeB.trustedRelayer()) as string;
  if (trustedB !== relayerAddress) {
    throw new Error(
      `Relayer key ${relayerAddress} is not the trustedRelayer of the Chain B bridge ` +
        `(${trustedB}); check the addresses or redeploy with deploy.ts (account #1 is the relayer)`,
    );
  }

  console.log("Relayer started");
  console.log(
    `  Chain A  rpc ${rpcUrlA}  chainId ${networkA.chainId}  bridge ${bridgeAddressA}`,
  );
  console.log(
    `  Chain B  rpc ${rpcUrlB}  chainId ${networkB.chainId}  bridge ${bridgeAddressB}`,
  );
  console.log(`  Relayer  ${relayerAddress} (trustedRelayer on Chain B)`);
  const relayerBalanceB = await providerB.getBalance(relayerAddress);
  if (relayerBalanceB === 0n) {
    console.log(
      "  Note:     the relayer has 0 ETH on Chain B — receiveMessage will fail; " +
        "for the ganache demo run npm run deploy:b:ganache (it funds the relayer)",
    );
  }
  console.log("Listening for MessageSent events on Chain A...");

  let relayedCount = 0;

  async function relay(task: RelayTask): Promise<void> {
    if (task.destinationChainId !== networkB.chainId) {
      console.log(
        `  [skip]    ${shortId(task.messageId)} is addressed to chain ${task.destinationChainId}, not this Chain B`,
      );
      return;
    }
    if (task.destinationBridge !== bridgeAddressB) {
      console.log(
        `  [skip]    ${shortId(task.messageId)} is addressed to bridge ${task.destinationBridge}, not this one`,
      );
      return;
    }
    if (await bridgeB.processedMessages(task.messageId)) {
      console.log(`  [skip]    ${shortId(task.messageId)} is already processed on Chain B`);
      return;
    }

    console.log(
      `  [Chain A] MessageSent ${shortId(task.messageId)} nonce=${task.nonce} ` +
        `payload=${describePayload(task.payload)} tx=${task.sourceTransactionHash}`,
    );

    const signature = await relayer.signMessage(getBytes(task.messageId));
    console.log(`  [Relayer] signed ${shortId(task.messageId)} with ${relayerAddress}`);

    const transaction = await bridgeB.receiveMessage(
      task.sourceChainId,
      task.sourceBridge,
      task.sender,
      task.nonce,
      task.payload,
      signature,
    );
    const receipt = await transaction.wait();
    console.log(
      `  [Chain B] MessageReceived ${shortId(task.messageId)} tx=${transaction.hash} ` +
        `block=${receipt?.blockNumber ?? "?"} (processed=${await bridgeB.processedMessages(task.messageId)})`,
    );
    relayedCount += 1;
  }

  let queue: Promise<unknown> = Promise.resolve();
  function enqueueRelay(task: RelayTask): void {
    queue = queue.then(async () => {
      try {
        await relay(task);
      } catch (error) {
        console.error(
          `  [error]   relaying ${shortId(task.messageId)} failed: ${errorText(error)}`,
        );
      }
    });
  }

  // Deliver messages that were emitted before the relayer was started.
  const pastEvents = (await bridgeA.queryFilter("MessageSent")) as EventLog[];
  const pending: RelayTask[] = [];
  for (const event of pastEvents) {
    const task = taskFromEventLog(event);
    if (!(await bridgeB.processedMessages(task.messageId))) {
      pending.push(task);
    }
  }
  if (pastEvents.length > 0) {
    console.log(
      `Backlog: ${pastEvents.length} MessageSent event(s) on Chain A, ` +
        `${pending.length} not delivered yet`,
    );
  }
  for (const task of pending) {
    await relay(task);
  }

  bridgeA.on(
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
      enqueueRelay({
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

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      console.log(`\nRelayer stopped (${relayedCount} message(s) relayed)`);
      process.exit(0);
    });
  }
}

main().catch((error) => {
  console.error(errorText(error));
  console.error(
    "\nHint: deployments/chainA.json and deployments/chainB.json must exist — " +
      "start both nodes and run npm run deploy:a && npm run deploy:b first, " +
      "or set RELAYER_BRIDGE_A / RELAYER_BRIDGE_B (see .env.example).",
  );
  process.exitCode = 1;
});
