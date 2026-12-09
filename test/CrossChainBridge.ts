import { expect } from "chai";
import { getBytes, hexlify, keccak256, toUtf8Bytes } from "ethers";
import { network } from "hardhat";

describe("CrossChainBridge", function () {
  it("accepts a relayer-signed message only once", async function () {
    const { ethers } = await network.getOrCreate();
    const [deployer, trustedRelayer, sender, submitter] = await ethers.getSigners();
    const bridge = await ethers.deployContract("CrossChainBridge", [trustedRelayer.address]);
    await bridge.waitForDeployment();

    const sourceChainId = 11_111n;
    const sourceBridge = "0x1111111111111111111111111111111111111111";
    const destinationChainId = (await ethers.provider.getNetwork()).chainId;
    const destinationBridge = await bridge.getAddress();
    const nonce = 7n;
    const payload = toUtf8Bytes("cross-chain test message");
    const messageId = await bridge.computeMessageId(
      sourceChainId,
      sourceBridge,
      destinationChainId,
      destinationBridge,
      sender.address,
      nonce,
      payload,
    );
    const signature = await trustedRelayer.signMessage(getBytes(messageId));
    const bridgeAsSubmitter = bridge.connect(submitter) as typeof bridge;

    const receive = bridgeAsSubmitter.receiveMessage(
      sourceChainId,
      sourceBridge,
      sender.address,
      nonce,
      payload,
      signature,
    );

    await expect(receive)
      .to.emit(bridge, "MessageReceived")
      .withArgs(messageId, sourceChainId, sender.address, nonce, payload);
    expect(await bridge.processedMessages(messageId)).to.equal(true);
    expect(await bridge.getReceivedMessage(messageId)).to.equal(hexlify(payload));

    await expect(
      bridgeAsSubmitter.receiveMessage(
        sourceChainId,
        sourceBridge,
        sender.address,
        nonce,
        payload,
        signature,
      ),
    ).to.be.revertedWith("Already processed");

    expect(deployer.address).not.to.equal(trustedRelayer.address);
  });

  it("rejects a signature from an untrusted account", async function () {
    const { ethers } = await network.getOrCreate();
    const [, trustedRelayer, sender, attacker] = await ethers.getSigners();
    const bridge = await ethers.deployContract("CrossChainBridge", [trustedRelayer.address]);
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const sourceBridge = "0x2222222222222222222222222222222222222222";
    const payload = toUtf8Bytes("forged message");
    const messageId = await bridge.computeMessageId(
      22_222n,
      sourceBridge,
      chainId,
      await bridge.getAddress(),
      sender.address,
      0n,
      payload,
    );
    const forgedSignature = await attacker.signMessage(getBytes(messageId));

    await expect(
      bridge.receiveMessage(
        22_222n,
        sourceBridge,
        sender.address,
        0n,
        payload,
        forgedSignature,
      ),
    ).to.be.revertedWith("Invalid relayer signature");
  });

  it("keeps a hash-locked message pending until the correct secret is revealed", async function () {
    const { ethers } = await network.getOrCreate();
    const [, trustedRelayer, sender, submitter] = await ethers.getSigners();
    const bridge = await ethers.deployContract("CrossChainBridge", [trustedRelayer.address]);
    await bridge.waitForDeployment();

    const sourceChainId = 33_333n;
    const sourceBridge = "0x3333333333333333333333333333333333333333";
    const destinationChainId = (await ethers.provider.getNetwork()).chainId;
    const destinationBridge = await bridge.getAddress();
    const nonce = 9n;
    const payload = toUtf8Bytes("release only with the secret");
    const secret = keccak256(toUtf8Bytes("correct horse battery staple"));
    const wrongSecret = keccak256(toUtf8Bytes("wrong secret"));
    const hashlock = keccak256(secret);
    const latestBlock = await ethers.provider.getBlock("latest");
    const timelock = BigInt((latestBlock?.timestamp ?? 0) + 3_600);
    const messageId = await bridge.computeHashLockedMessageId(
      sourceChainId,
      sourceBridge,
      destinationChainId,
      destinationBridge,
      sender.address,
      nonce,
      payload,
      hashlock,
      timelock,
    );
    const signature = await trustedRelayer.signMessage(getBytes(messageId));
    const bridgeAsSubmitter = bridge.connect(submitter) as typeof bridge;

    await expect(
      bridgeAsSubmitter.receiveHashLockedMessage(
        sourceChainId,
        sourceBridge,
        sender.address,
        nonce,
        payload,
        hashlock,
        timelock,
        signature,
      ),
    )
      .to.emit(bridge, "HashLockedMessagePending")
      .withArgs(
        messageId,
        sourceChainId,
        sender.address,
        nonce,
        hashlock,
        timelock,
        payload,
      );

    expect(await bridge.processedMessages(messageId)).to.equal(true);
    expect(await bridge.deliveredMessages(messageId)).to.equal(false);
    await expect(bridge.getReceivedMessage(messageId)).to.be.revertedWith(
      "Message not delivered",
    );
    await expect(
      bridge.claimHashLockedMessage(messageId, wrongSecret),
    ).to.be.revertedWith("Invalid secret");

    await expect(bridge.claimHashLockedMessage(messageId, secret))
      .to.emit(bridge, "HashLockedMessageClaimed")
      .withArgs(messageId, secret);
    expect(await bridge.deliveredMessages(messageId)).to.equal(true);
    expect(await bridge.getReceivedMessage(messageId)).to.equal(hexlify(payload));
    await expect(
      bridgeAsSubmitter.receiveHashLockedMessage(
        sourceChainId,
        sourceBridge,
        sender.address,
        nonce,
        payload,
        hashlock,
        timelock,
        signature,
      ),
    ).to.be.revertedWith("Already processed");
  });
});
