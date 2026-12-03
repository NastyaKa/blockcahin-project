// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/// @title CrossChainBridge
/// @notice Prototype bridge that accepts messages signed by one trusted relayer.
/// @dev The contract transfers data, not assets. A production bridge needs a
///      stronger validator model, finality rules, rate limits, and monitoring.
contract CrossChainBridge {
    using MessageHashUtils for bytes32;

    /// @notice Address whose signatures authorize incoming messages.
    address public immutable trustedRelayer;

    /// @notice The next source-chain nonce used by sendMessage.
    uint256 public nextNonce;

    /// @notice True after a message has been accepted on this chain.
    mapping(bytes32 messageId => bool processed) public processedMessages;

    mapping(bytes32 messageId => bytes payload) private receivedMessages;

    event MessageSent(
        bytes32 indexed messageId,
        uint256 indexed sourceChainId,
        uint256 indexed destinationChainId,
        address sourceBridge,
        address destinationBridge,
        address sender,
        uint256 nonce,
        bytes payload
    );

    event MessageReceived(
        bytes32 indexed messageId,
        uint256 indexed sourceChainId,
        address indexed sender,
        uint256 nonce,
        bytes payload
    );

    constructor(address relayer) {
        require(relayer != address(0), "Relayer is zero address");
        trustedRelayer = relayer;
    }

    /// @notice Emits a message for a relayer to forward to another chain.
    /// @param destinationChainId Chain ID of the receiving network.
    /// @param destinationBridge CrossChainBridge address on the receiving network.
    /// @param payload Arbitrary message bytes.
    /// @return messageId Globally scoped identifier of the emitted message.
    function sendMessage(
        uint256 destinationChainId,
        address destinationBridge,
        bytes calldata payload
    ) external returns (bytes32 messageId) {
        require(destinationChainId != block.chainid, "Destination is source chain");
        require(destinationBridge != address(0), "Destination bridge is zero");
        require(payload.length != 0, "Payload is empty");

        uint256 nonce = nextNonce;
        nextNonce = nonce + 1;

        messageId = computeMessageId(
            block.chainid,
            address(this),
            destinationChainId,
            destinationBridge,
            msg.sender,
            nonce,
            payload
        );

        emit MessageSent(
            messageId,
            block.chainid,
            destinationChainId,
            address(this),
            destinationBridge,
            msg.sender,
            nonce,
            payload
        );
    }

    /// @notice Verifies and stores a message emitted by a bridge on another chain.
    /// @dev Anyone may submit the transaction, but trustedRelayer must have signed
    ///      the exact messageId. The processed flag prevents replay on this bridge.
    function receiveMessage(
        uint256 sourceChainId,
        address sourceBridge,
        address sender,
        uint256 nonce,
        bytes calldata payload,
        bytes calldata signature
    ) external returns (bytes32 messageId) {
        require(sourceChainId != block.chainid, "Source is destination chain");
        require(sourceBridge != address(0), "Source bridge is zero");

        messageId = computeMessageId(
            sourceChainId,
            sourceBridge,
            block.chainid,
            address(this),
            sender,
            nonce,
            payload
        );

        require(!processedMessages[messageId], "Already processed");
        require(
            ECDSA.recover(messageId.toEthSignedMessageHash(), signature) == trustedRelayer,
            "Invalid relayer signature"
        );

        // Mark before any future external interaction (checks-effects-interactions).
        processedMessages[messageId] = true;
        receivedMessages[messageId] = payload;

        emit MessageReceived(messageId, sourceChainId, sender, nonce, payload);
    }

    /// @notice Returns payload stored for a successfully received message.
    function getReceivedMessage(bytes32 messageId) external view returns (bytes memory) {
        require(processedMessages[messageId], "Message not processed");
        return receivedMessages[messageId];
    }

    /// @notice Computes the same identifier on source, relayer, and destination.
    function computeMessageId(
        uint256 sourceChainId,
        address sourceBridge,
        uint256 destinationChainId,
        address destinationBridge,
        address sender,
        uint256 nonce,
        bytes memory payload
    ) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                sourceChainId,
                sourceBridge,
                destinationChainId,
                destinationBridge,
                sender,
                nonce,
                payload
            )
        );
    }
}
