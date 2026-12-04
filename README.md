# Cross-Blockchain Communication Prototype

An educational prototype for transferring signed messages between two local Ethereum networks.
The contract on Chain A emits an event, a trusted relayer signs the `messageId`, and the contract
on Chain B verifies the signature and prevents the same `messageId` from being processed twice.

## Requirements

- Node.js 22.13+ (tested with Node.js 24)
- npm

## Installation

```powershell
npm install
npm run build
```

## Local Testing

Testing the entire prototype takes a couple of minutes and requires five terminals in the project root.
The nodes (terminals 1–2) and the relayer (terminal 4) must remain running; the message-sending
and attack commands are executed in terminal 5.

Terminal 1 - Chain A (`chainId = 31337`, port 8545):

```powershell
npm run node:a
```

Terminal 2 - Chain B (`chainId = 31338`, port 8546):

```powershell
npm run node:b
```

Expected output: a list of accounts with 10000 ETH and the line
`Started HTTP and WebSocket JSON-RPC server at http://127.0.0.1:8545` (and port 8546 in the second
terminal).

Terminal 3 - deployment to both networks:

```powershell
npm run deploy:a
npm run deploy:b
```

Expected output:

```text
chainA deployment complete
  chainId:          31337
  contract:         0x5FbDB2315678afecb367f032d93F642f64180aa3
  trusted relayer:  0x70997970C51812dc3A010C7d01b50e0d17dc79C8
  deployer:         0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```

A similar block is displayed for `chainB` (chainId 31338, a different contract address). The addresses
are automatically saved in `deployments/chainA.json` and `deployments/chainB.json` —
there is no need to enter them manually. These files are not intended to be committed: after
restarting the local nodes, the contracts must be redeployed.

Terminal 4 - relayer (start after deployment and leave running):

```powershell
npm run relayer
```

Expected output:

```text
Relayer started
  Chain A  rpc http://127.0.0.1:8545  chainId 31337  bridge 0x…
  Chain B  rpc http://127.0.0.1:8546  chainId 31338  bridge 0x…
  Relayer  0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (trustedRelayer on Chain B)
Listening for MessageSent events on Chain A...
```

The relayer listens for `MessageSent` events on Chain A, signs the `messageId` using the relayer's key
(Hardhat account #1, the same account that `deploy.ts` specifies as `trustedRelayer`), and submits
`receiveMessage` on Chain B. Messages sent before the relayer starts are delivered at startup.
If no contract exists at the specified address or the relayer's key does not correspond to the
contract's `trustedRelayer` on Chain B, the relayer refuses to run and reports what needs to be fixed.

Terminal 5 - sending a message:

```powershell
npm run send:message -- "Hello Chain B!"
```

Expected output in terminal 5:

```text
[Chain A] MessageSent
  sender:    0x90F79bf6EB2c4f870365E785982E1f101E93b906
  messageId: 0x…
  payload:   Hello Chain B!
  route:     chainA → chainB
  tx:        0x…
Waiting for the relayer to deliver it to Chain B...
[Chain B] delivered: processed=true
```

Expected output in terminal 4 - three lines for each message:

```text
[Chain A] MessageSent 0x… nonce=0 payload="Hello Chain B!" tx=0x…
[Relayer] signed 0x… with 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
[Chain B] MessageReceived 0x… tx=0x… block=2 (processed=true)
```

The message text is passed as an argument. Any number of messages can be sent consecutively,
and the `nonce` will increase (0, 1, 2, …). The sender and route can also be specified using arguments,
so no files need to be edited:

```bash
npm run send:message -- "Hello Chain B!"                      # sender - account #3 (default)
npm run send:message -- --from 5 "Second message"             # sender - account #5
npm run send:message -- --from 0x90f79bf6eb2c4f870365e785982e1f101e93b906 "By address"
SEND_FROM=7 npm run send:message -- "From account 7"          # same option using an environment variable
```

Options: `--from <index|address>` specifies the sender on the Chain A node (default: 3);
`--src <name>` / `--dst <name>` specify which files in `deployments/` to use for the
source and destination networks (default: `chainA` → `chainB`). The same values can be set
using the `SEND_FROM` / `SEND_SRC` / `SEND_DST` environment variables, and `--help`
displays a quick reference. The relayer listens to Chain A and delivers messages to Chain B,
so messages with a different `--src` are not currently relayed.

In the same terminal 5, attempt a replay attack: the script takes the calldata of a previously
accepted `receiveMessage` transaction (including the relayer's signature) and resubmits the
same bytes from a different account:

```powershell
npm run attack:replay
```

Expected output:

```text
PASS: transaction reverted with 'Already processed'
```

Additional checks: `npm run check:replay` performs the same replay check using a single script,
without a running relayer; `npm test` runs contract unit tests; `npm run typecheck` checks TypeScript types.

If all the steps above succeed, the prototype is working: the message has been delivered from Chain A
to Chain B, and repeated delivery of the same `messageId` has been blocked by the contract.

### Contract Addresses

There is no need to enter addresses manually: `npm run deploy:a` / `npm run deploy:b` save them in
`deployments/chainA.json` and `deployments/chainB.json`, and the relayer reads these files automatically.

If the addresses need to be provided manually (for example, if the nodes are running on another machine),
copy `.env.example` to `.env` and specify `RELAYER_BRIDGE_A` / `RELAYER_BRIDGE_B`
(and `RELAYER_RPC_A` / `RELAYER_RPC_B` if necessary).

## Testing Across Different Networks (Hardhat + Ganache)

The basic scenario starts two nodes using the same Hardhat client. The prototype's ability to operate
across different networks is better demonstrated by running Chain B with a different client —
Ganache. It has its own set of accounts and keys, but the relayer still delivers the message.
Ganache is installed along with the other dependencies (`npm install`).

1. Terminal 1 - Chain A, as usual: `npm run node:a`.
2. Terminal 2 - Chain B on Ganache (port 8546, chainId 31338, its own accounts):

   ```powershell
   npm run node:b:ganache
   ```

3. Terminal 3: `npm run deploy:a`, followed by `npm run deploy:b:ganache`. The latter
   compiles a Ganache-compatible version of the contract (its EVM does not support the
   Cancun opcodes used in the main build), deploys it, registers the relayer address from Chain A as
   `trustedRelayer` (the relayer account does not exist among Ganache's accounts), and funds that address
   with 1 ETH on Chain B. The relayer needs to pay gas fees from the same address on the other network.
4. Terminal 4 - relayer, as usual: `npm run relayer`.
5. Terminal 5: `npm run send:message -- "Hello Ganache!"` (the `--from` options work
   as in the basic scenario), followed by `npm run attack:replay`.

The expected results are the same: `delivered: processed=true` and `PASS` from the replay attack test
(the Ganache log also displays `Revert reason: Already processed`). Note the account lists
in terminals 1 and 2: they are different. The networks are independent, and the only link between
them is the relayer's key. To return to two Hardhat nodes, stop Ganache, run
`npm run node:b`, and redeploy the contract using `npm run deploy:b`.

## How the Contract Works

1. `sendMessage` computes the `messageId` and emits `MessageSent`.
2. `messageId` is computed using `keccak256(abi.encode(...))` over both networks and contracts,
   the sender, nonce, and payload.
3. The relayer reads the event and signs the bytes of the `messageId`.
4. `receiveMessage` recomputes the ID, recovers the signer's address using ECDSA,
   and compares it with `trustedRelayer`.
5. Upon successful processing, `processedMessages[messageId]` is set to `true`. A repeated call
   with the same data reverts with `Already processed`.

## Trust assumptions

The prototype assumes a single honest relayer. It cannot modify an already signed message,
but it can delay or censor delivery, and if its key is compromised, false messages can be signed.
Practical improvements include a multisig/validator set, threshold signatures, light-client verification
or ZK proofs, finality confirmations, and rate limits.

## Testing & Data: benchmark

Start both networks, deploy the contracts, and leave the relayer running.
In a separate terminal, execute `npm run benchmark -- 20` (or use 50/100).
The script sends messages sequentially, measures the time from the `sendMessage` call
to the first observation of `processedMessages=true` on Chain B,
verifies the stored payload, and checks that exactly one `MessageReceived` event exists.
Chain B is polled every 100 ms plus RPC time. The timeout is 60 seconds.
Avg/Min/Max are calculated only for successfully delivered messages; failures are counted
separately. The CSV file is saved as `results/benchmark-<uuid>.csv`.
To verify replay protection after the benchmark, execute `npm run attack:replay`.
Local measurements do not reflect the finality or latency of public networks.
