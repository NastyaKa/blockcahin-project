import { Contract, Interface, JsonRpcProvider, toUtf8Bytes } from "ethers";
import type { InterfaceAbi, JsonRpcSigner, LogDescription } from "ethers";
import { readFile } from "node:fs/promises";
import path from "node:path";

type Deployment = {
  network: string;
  chainId: number;
  rpcUrl: string;
  contractAddress: string;
};

type Options = {
  text: string | undefined;
  from: string | undefined;
  src: string;
  dst: string;
};

function usage(): string {
  return [
    "Usage: npm run send:message -- [options] [text]",
    "",
    "  text                    message text (default \"Hello <dst>! <time>\")",
    "  --from <n | 0xaddress>  sender: account index on the source node or its",
    "                          address; default 3; env SEND_FROM",
    "  --src <name>            source network, deployments/<name>.json;",
    "                          default chainA; env SEND_SRC",
    "  --dst <name>            destination network, deployments/<name>.json;",
    "                          default chainB; env SEND_DST",
    "",
    "Examples:",
    "  npm run send:message -- \"Hello Chain B!\"",
    "  npm run send:message -- --from 5 \"Second message\"",
    "  SEND_FROM=7 npm run send:message -- \"From account 7\"",
  ].join("\n");
}

function requireValue(rest: string[], option: string): string {
  const value = rest.shift();
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${option} requires a value\n\n${usage()}`);
  }
  return value;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    text: undefined,
    from: process.env.SEND_FROM,
    src: process.env.SEND_SRC ?? "chainA",
    dst: process.env.SEND_DST ?? "chainB",
  };
  const rest = [...argv];
  while (rest.length > 0) {
    const argument = rest.shift();
    if (argument === undefined) break;
    if (argument === "--help" || argument === "-h") {
      console.log(usage());
      process.exit(0);
    } else if (argument === "--from" || argument === "-f") {
      options.from = requireValue(rest, argument);
    } else if (argument === "--src") {
      options.src = requireValue(rest, argument);
    } else if (argument === "--dst") {
      options.dst = requireValue(rest, argument);
    } else if (argument.startsWith("--")) {
      throw new Error(`Unknown option ${argument}\n\n${usage()}`);
    } else if (options.text === undefined) {
      options.text = argument;
    } else {
      throw new Error(`Unexpected extra argument "${argument}"\n\n${usage()}`);
    }
  }
  return options;
}

async function resolveSender(
  provider: JsonRpcProvider,
  from: string,
): Promise<JsonRpcSigner> {
  if (/^0x[0-9a-fA-F]{40}$/.test(from)) {
    const accounts = await provider.listAccounts();
    const index = accounts.findIndex(
      (account) => account.address.toLowerCase() === from.toLowerCase(),
    );
    if (index < 0) {
      const known = accounts
        .map((account, i) => `  --from ${i}  ${account.address}`)
        .join("\n");
      throw new Error(
        `${from} is not an unlocked account of the source node.\n` +
          `Pass an index or use one of:\n${known}`,
      );
    }
    return provider.getSigner(index);
  }
  if (!/^\d+$/.test(from)) {
    throw new Error(
      `--from must be an account index (e.g. 3) or an address, got "${from}"`,
    );
  }
  return provider.getSigner(Number(from));
}

async function loadJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const root = process.cwd();
  const [source, destination, artifact] = await Promise.all([
    loadJson<Deployment>(path.join(root, "deployments", `${options.src}.json`)),
    loadJson<Deployment>(path.join(root, "deployments", `${options.dst}.json`)),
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

  const text =
    options.text ?? `Hello ${options.dst}! ${new Date().toISOString()}`;
  if (text.length === 0) {
    throw new Error("Message text is empty — pass it as the first argument");
  }
  const payload = toUtf8Bytes(text);

  if (source.chainId === destination.chainId) {
    throw new Error("Source and destination must be different networks");
  }
  const sourceProvider = new JsonRpcProvider(source.rpcUrl);
  const sender = await resolveSender(sourceProvider, options.from ?? "3");
  const senderAddress = await sender.getAddress();
  const sourceBridge = new Contract(source.contractAddress, artifact.abi, sender);

  const sentTransaction = await sourceBridge.sendMessage(
    destination.chainId,
    destination.contractAddress,
    payload,
  );
  const sentReceipt = await sentTransaction.wait();

  const contractInterface = new Interface(artifact.abi);
  const sentEvent = sentReceipt?.logs
    .map((log: { topics: readonly string[]; data: string }) => {
      try {
        return contractInterface.parseLog({ topics: log.topics, data: log.data });
      } catch {
        return null;
      }
    })
    .find((event: LogDescription | null) => event?.name === "MessageSent");

  if (!sentEvent) throw new Error("MessageSent event was not found");
  const messageId: string = sentEvent.args.messageId;

  console.log(`[${source.network}] MessageSent`);
  console.log(`  sender:    ${senderAddress}`);
  console.log(`  messageId: ${messageId}`);
  console.log(`  payload:   ${text}`);
  console.log(`  route:     ${source.network} → ${destination.network}`);
  console.log(`  tx:        ${sentTransaction.hash}`);
  console.log(`Waiting for the relayer to deliver it to ${destination.network}...`);

  const destinationProvider = new JsonRpcProvider(destination.rpcUrl);
  const destinationBridge = new Contract(
    destination.contractAddress,
    artifact.abi,
    destinationProvider,
  );

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await destinationBridge.deliveredMessages(messageId)) {
      console.log(`[${destination.network}] delivered=true`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  console.error(
    "Not delivered within 60 s — is `npm run relayer` running in another terminal? " +
      "(it must be running and funded on the destination network)",
  );
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(errorText(error));
  console.error(
    "\nHint: start both nodes and run npm run deploy:a && npm run deploy:b first " +
      "(or deploy:b:ganache for the ganache setup).",
  );
  process.exitCode = 1;
});
