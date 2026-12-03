import hardhatToolboxMochaEthers from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import { defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxMochaEthers],
  solidity: {
    version: "0.8.28",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  networks: {
    hardhatChainA: {
      type: "edr-simulated",
      chainType: "l1",
      chainId: 31_337,
    },
    hardhatChainB: {
      type: "edr-simulated",
      chainType: "l1",
      chainId: 31_338,
    },
    chainA: {
      type: "http",
      chainType: "l1",
      url: "http://127.0.0.1:8545",
      chainId: 31_337,
      accounts: "remote",
    },
    chainB: {
      type: "http",
      chainType: "l1",
      url: "http://127.0.0.1:8546",
      chainId: 31_338,
      accounts: "remote",
    },
  },
});
