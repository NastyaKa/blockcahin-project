# Bidirectional Cross-Blockchain Communication Prototype

An educational prototype for transferring signed messages in both directions between two independent
Ethereum-compatible networks. The same `CrossChainBridge` contract is deployed on Chain A and Chain B.
A trusted relayer watches both contracts and delivers messages over both routes:

```text
Chain A  ── MessageSent ──> Relayer ── receiveMessage ──> Chain B
Chain A  <─ receiveMessage ─ Relayer <── MessageSent ─── Chain B
```

The destination contract verifies the relayer signature and prevents the same `messageId` from being
processed twice. An optional HTLC-style flow keeps a message pending until a secret is revealed before
a deadline.

## Requirements

- Node.js 22.13+ (tested with Node.js 24)
- npm
- Python 3.10+ (only needed to generate benchmark charts)

## Installation

```powershell
npm install
npm run build
```

To install the charting dependency in a project-local virtual environment on Windows:

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

## Local demo

The full demo uses five terminals in the project root.

Terminal 1 — Chain A (`chainId = 31337`, port 8545):

```powershell
npm run node:a
```

Terminal 2 — Chain B (`chainId = 31338`, port 8546):

```powershell
npm run node:b
```

Terminal 3 — deploy the same bridge contract to both networks:

```powershell
npm run deploy:a
npm run deploy:b
```

Deployment data is written to `deployments/chainA.json` and `deployments/chainB.json`. These files are
local because restarting a local node removes its contracts.

Terminal 4 — start the bidirectional relayer:

```powershell
npm run relayer
```

Expected startup output includes:

```text
Bidirectional relayer started
  Relayer  0x... (trusted on both chains)
Listening in both directions: Chain A ↔ Chain B
```

The relayer uses the same identity on both networks and therefore must have native currency for gas on
both networks. It checks that both bridge contracts trust its public address before it starts. It also
processes historical `MessageSent` and `HashLockedMessageSent` events after a restart.

Terminal 5 — send normal messages in both directions:

```powershell
npm run send:a:b -- "Hello Chain B!"
npm run send:b:a -- "Hello Chain A!"
```

The generic command supports any configured route:

```powershell
npm run send:message -- --src chainA --dst chainB --from 3 "A to B"
npm run send:message -- --src chainB --dst chainA --from 5 "B to A"
```

`--from` accepts an unlocked account index or address on the source node. The relayer pays destination
gas; the original sender pays source gas.

## Replay protection

Replay the latest accepted transaction on either destination:

```powershell
npm run attack:replay:b
npm run attack:replay:a
```

Expected result:

```text
PASS: transaction reverted with 'Already processed'
```

`npm run check:replay` performs a standalone replay check in both directions without a running relayer.

## Optional hash-locked messages

The bridge also supports an HTLC-style conditional message:

```text
1. Sender chooses secret and publishes hashlock = keccak256(secret).
2. Source bridge emits HashLockedMessageSent with hashlock and timelock.
3. Relayer signs and creates a pending message on the destination.
4. The destination does not mark it delivered until the correct secret is revealed.
5. After the timelock, an unclaimed pending payload can be expired.
```

Run the complete pending-and-claim demo in either direction:

```powershell
npm run send:htlc:a:b -- "Conditional A to B"
npm run send:htlc:b:a -- "Conditional B to A"
```

The default deadline is five minutes. It can be changed with `--ttl`, for example:

```powershell
npm run send:htlc -- --src chainA --dst chainB --ttl 600 "Release with secret"
```

This mechanism provides conditional finalization and timeout semantics. It is not a financial HTLC:
the contract does not escrow assets. More importantly, it does **not** make a single trusted relayer
trustless. A compromised relayer key can still authorize a fabricated message. Validator quorums,
light-client proofs, or ZK proofs are needed to address that threat.

## Contract architecture

### Normal message

1. `sendMessage` creates a globally scoped ID and emits `MessageSent`.
2. The ID is `keccak256(abi.encode(...))` over source/destination chain IDs and bridge addresses,
   sender, nonce, and payload.
3. The relayer reads the event and signs the exact ID.
4. `receiveMessage` recomputes the ID, recovers the signer with ECDSA, and checks
   `trustedRelayer`.
5. `processedMessages[messageId]` prevents replay and `deliveredMessages[messageId]` confirms delivery.

### Hash-locked message

`sendHashLockedMessage` and `receiveHashLockedMessage` include the hashlock and timelock in the signed
ID. The destination first stores a pending record. `claimHashLockedMessage` verifies the preimage and
finalizes delivery, while `expireHashLockedMessage` removes an unclaimed payload after the deadline.

Both deployed contracts expose all send and receive functions. Direction is selected by the destination
chain ID and bridge address, not by different contract code.

## Trust assumptions

The prototype assumes one honest relayer. ECDSA protects a relayer-signed message from third-party
modification, and replay protection rejects duplicate IDs. However, the relayer can delay or censor an
event, and a compromised relayer key can sign data that never appeared on the source chain.

Production improvements include:

- multiple independent relayers with a signature threshold;
- source-chain finality requirements and reorganization handling;
- durable queues, retries, nonce management, and monitoring;
- rate limits and relayer balance alerts;
- light-client, Merkle, or ZK verification of source events;
- KMS/HSM-backed signing instead of a plaintext private key.

## Bidirectional benchmark

Start both networks, deploy both contracts, and leave the relayer running. Then run:

```powershell
npm run benchmark -- 20
```

The number is the message count **per direction**, so this example sends 20 A→B and 20 B→A messages.
For every message, the benchmark measures from the source `sendMessage` call until
`deliveredMessages=true` on the destination, verifies the stored payload, and requires exactly one
`MessageReceived` event. Results are saved as `results/benchmark-<uuid>.csv` with a `direction` column.
Local latency does not represent public-chain confirmation or finality time.

Generate a PNG chart from a benchmark CSV:

```powershell
.\.venv\Scripts\python.exe scripts\visualize.py results\benchmark-<uuid>.csv
```

The chart is written next to the CSV with the same base filename.

## Different local clients: Hardhat + Ganache

To demonstrate communication between independent clients, replace the second Hardhat node with Ganache:

```powershell
npm run node:a
npm run node:b:ganache
npm run deploy:a
npm run deploy:b:ganache
npm run relayer
```

`deploy:b:ganache` compiles a Ganache-compatible contract, deploys it, registers the same relayer
identity, and funds that address with one test ETH on Chain B. Ganache's unlocked accounts can send
B→A messages, while the shared relayer identity submits destination transactions in both directions.

## Configuration and checks

Copy `.env.example` to `.env` to override RPC URLs, bridge addresses, or the development relayer key.
Never reuse the included Hardhat test key on a public network.

```powershell
npm run build
npm run typecheck
npm test
```
