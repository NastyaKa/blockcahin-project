import { Contract, Interface, JsonRpcProvider, hexlify, toUtf8Bytes } from "ethers";
import type { InterfaceAbi, LogDescription, EventLog } from "ethers";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";

type Deployment = { chainId: number; rpcUrl: string; contractAddress: string };
async function load<T>(file: string): Promise<T> { return JSON.parse(await readFile(file, "utf8")) as T; }
async function main() {
  const count = Number(process.argv[2] ?? 20);
  if (!Number.isSafeInteger(count) || count < 1 || count > 1000) throw new Error("Count must be 1–1000");
  const [a,b,artifact] = await Promise.all([
    load<Deployment>("deployments/chainA.json"), load<Deployment>("deployments/chainB.json"),
    load<{abi: InterfaceAbi}>("artifacts/contracts/CrossChainBridge.sol/CrossChainBridge.json")
  ]);
  const pa = new JsonRpcProvider(a.rpcUrl, undefined, {cacheTimeout: -1});
  const pb = new JsonRpcProvider(b.rpcUrl, undefined, {cacheTimeout: -1});
  const rows: {message:number; message_id:string; latency_ms:number|null; status:string}[] = [];
  const run = randomUUID();
  await mkdir("results", {recursive:true});
  const file = `results/benchmark-${run}.csv`;
  try {
    if ((await pa.getNetwork()).chainId !== BigInt(a.chainId) || (await pb.getNetwork()).chainId !== BigInt(b.chainId) || a.chainId === b.chainId) throw new Error("Unexpected chain IDs");
    if (await pa.getCode(a.contractAddress) === "0x" || await pb.getCode(b.contractAddress) === "0x") throw new Error("Deploy both contracts first");
    const source = new Contract(a.contractAddress, artifact.abi, await pa.getSigner(3));
    const dest = new Contract(b.contractAddress, artifact.abi, pb);
    const iface = new Interface(artifact.abi);
    for (let i=1;i<=count;i++) {
      const payload = toUtf8Bytes(`Benchmark ${run} #${i}`);
      let id = "";
      try {
        const fromBlock = await pb.getBlockNumber();
        const start = performance.now();
        const tx = await source.sendMessage(b.chainId,b.contractAddress,payload);
        const receipt = await tx.wait(1,60000);
        const event = receipt?.logs.map((log:{topics:readonly string[];data:string})=>{try{return iface.parseLog(log);}catch{return null;}}).find((e:LogDescription|null)=>e?.name === "MessageSent");
        if (!event) throw new Error("MessageSent missing");
        id = event.args.messageId;
        console.log(`[${new Date().toISOString()}] [Chain A] ${i}/${count} MessageSent ${id}`);
        const deadline = start + 60000;
        let latency: number|null = null;
        while (performance.now() < deadline) {
          if (await dest.processedMessages(id)) {
            latency = performance.now()-start;
            if (latency > 60000) throw new Error("Delivery observed after deadline");
            const stored = await dest.getReceivedMessage(id);
            if (stored.toLowerCase() !== hexlify(payload).toLowerCase()) throw new Error("Payload mismatch");
            const events = await dest.queryFilter(dest.filters.MessageReceived(id),fromBlock,"latest") as EventLog[];
            if (events.length !== 1) throw new Error("Expected exactly one MessageReceived event");
            break;
          }
          await new Promise(r=>setTimeout(r,100));
        }
        if (latency === null) throw new Error("Delivery timeout (60 s)");
        rows.push({message:i,message_id:id,latency_ms:Number(latency.toFixed(2)),status:"PASS"});
        console.log(`[${new Date().toISOString()}] [Chain B] delivered | ${latency.toFixed(2)} ms | PASS`);
      } catch(e) {
        rows.push({message:i,message_id:id,latency_ms:null,status:"FAIL"});
        console.error(`Message ${i}:`,e);
      }
      await writeFile(file,"message,message_id,latency_ms,status\n"+rows.map(r=>`${r.message},${r.message_id},${r.latency_ms??""},${r.status}`).join("\n")+"\n");
    }
    const values = rows.flatMap(r=>r.latency_ms===null?[]:[r.latency_ms]);
    console.table([{attempted:count,delivered:values.length,failed:count-values.length,avg_ms:values.length?(values.reduce((x,y)=>x+y,0)/values.length).toFixed(2):"N/A",min_ms:values.length?Math.min(...values):"N/A",max_ms:values.length?Math.max(...values):"N/A"}]);
    console.log(`CSV: ${file}`);
    if(values.length!==count) process.exitCode=1;
  } finally { pa.destroy(); pb.destroy(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
