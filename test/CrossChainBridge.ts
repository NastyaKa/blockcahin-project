import { expect } from "chai";
import { getBytes, hexlify, toUtf8Bytes } from "ethers";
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
});
