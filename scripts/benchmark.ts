import { Contract, Interface, JsonRpcProvider, hexlify, toUtf8Bytes } from "ethers";
import type { EventLog, InterfaceAbi, LogDescription } from "ethers";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";

type Deployment = {
  network: string;
  chainId: number;
  rpcUrl: string;
  contractAddress: string;
};

type Row = {
  message: number;
  direction: string;
  message_id: string;
  latency_ms: number | null;
  status: string;
};

async function load<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}

async function main() {
  const countPerDirection = Number(process.argv[2] ?? 20);
  if (!Number.isSafeInteger(countPerDirection) || countPerDirection < 1 || countPerDirection > 1000) {
    throw new Error("Count per direction must be 1–1000");
  }
  const [chainA, chainB, artifact] = await Promise.all([
    load<Deployment>("deployments/chainA.json"),
    load<Deployment>("deployments/chainB.json"),
    load<{ abi: InterfaceAbi }>(
      "artifacts/contracts/CrossChainBridge.sol/CrossChainBridge.json",
    ),
  ]);
  const providerA = new JsonRpcProvider(chainA.rpcUrl, undefined, { cacheTimeout: -1 });
  const providerB = new JsonRpcProvider(chainB.rpcUrl, undefined, { cacheTimeout: -1 });
  const rows: Row[] = [];
  const run = randomUUID();
  const iface = new Interface(artifact.abi);
  await mkdir("results", { recursive: true });
  const file = `results/benchmark-${run}.csv`;

  const routes = [
    { source: chainA, destination: chainB, sourceProvider: providerA, destinationProvider: providerB },
    { source: chainB, destination: chainA, sourceProvider: providerB, destinationProvider: providerA },
  ];
  const total = countPerDirection * routes.length;

  try {
    if (
      (await providerA.getNetwork()).chainId !== BigInt(chainA.chainId) ||
      (await providerB.getNetwork()).chainId !== BigInt(chainB.chainId) ||
      chainA.chainId === chainB.chainId
    ) {
      throw new Error("Unexpected chain IDs");
    }
    if (
      (await providerA.getCode(chainA.contractAddress)) === "0x" ||
      (await providerB.getCode(chainB.contractAddress)) === "0x"
    ) {
      throw new Error("Deploy both contracts first");
    }

    let messageNumber = 0;
    for (const route of routes) {
      const direction = `${route.source.network}->${route.destination.network}`;
      const source = new Contract(
        route.source.contractAddress,
        artifact.abi,
        await route.sourceProvider.getSigner(3),
      );
      const destination = new Contract(
        route.destination.contractAddress,
        artifact.abi,
        route.destinationProvider,
      );
      for (let index = 1; index <= countPerDirection; index += 1) {
        messageNumber += 1;
        const payload = toUtf8Bytes(`Benchmark ${run} ${direction} #${index}`);
        let messageId = "";
        try {
          const fromBlock = await route.destinationProvider.getBlockNumber();
          const start = performance.now();
          const transaction = await source.sendMessage(
            route.destination.chainId,
            route.destination.contractAddress,
            payload,
          );
          const receipt = await transaction.wait(1, 60_000);
          const event = receipt?.logs
            .map((log: { topics: readonly string[]; data: string }) => {
              try {
                return iface.parseLog(log);
              } catch {
                return null;
              }
            })
            .find((item: LogDescription | null) => item?.name === "MessageSent");
          if (!event) throw new Error("MessageSent missing");
          messageId = event.args.messageId;
          console.log(
            `[${new Date().toISOString()}] [${direction}] ${index}/${countPerDirection} MessageSent ${messageId}`,
          );

          const deadline = start + 60_000;
          let latency: number | null = null;
          while (performance.now() < deadline) {
            if (await destination.deliveredMessages(messageId)) {
              latency = performance.now() - start;
              const stored = await destination.getReceivedMessage(messageId);
              if (stored.toLowerCase() !== hexlify(payload).toLowerCase()) {
                throw new Error("Payload mismatch");
              }
              const events = (await destination.queryFilter(
                destination.filters.MessageReceived(messageId),
                fromBlock,
                "latest",
              )) as EventLog[];
              if (events.length !== 1) {
                throw new Error("Expected exactly one MessageReceived event");
              }
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          if (latency === null) throw new Error("Delivery timeout (60 s)");
          rows.push({
            message: messageNumber,
            direction,
            message_id: messageId,
            latency_ms: Number(latency.toFixed(2)),
            status: "PASS",
          });
          console.log(`  delivered in ${latency.toFixed(2)} ms | PASS`);
        } catch (error) {
          rows.push({
            message: messageNumber,
            direction,
            message_id: messageId,
            latency_ms: null,
            status: "FAIL",
          });
          console.error(`${direction} message ${index}:`, error);
        }
        await writeFile(
          file,
          "message,direction,message_id,latency_ms,status\n" +
            rows
              .map(
                (row) =>
                  `${row.message},${row.direction},${row.message_id},${row.latency_ms ?? ""},${row.status}`,
              )
              .join("\n") +
            "\n",
        );
      }
    }

    const values = rows.flatMap((row) =>
      row.latency_ms === null ? [] : [row.latency_ms],
    );
    console.table([
      {
        attempted: total,
        delivered: values.length,
        failed: total - values.length,
        avg_ms: values.length
          ? (values.reduce((left, right) => left + right, 0) / values.length).toFixed(2)
          : "N/A",
        min_ms: values.length ? Math.min(...values) : "N/A",
        max_ms: values.length ? Math.max(...values) : "N/A",
      },
    ]);
    console.log(`CSV: ${file}`);
    if (values.length !== total) process.exitCode = 1;
  } finally {
    providerA.destroy();
    providerB.destroy();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
