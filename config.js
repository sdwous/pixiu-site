// PIXIU — public site configuration.
// The mint contract address is filled in at launch; while it is empty the site
// renders in "awaiting launch" mode with the full specification on display.
window.PIXIU_CONFIG = {
  chainId: 56,
  chainName: "BNB Chain",
  rpc: [
    "https://bsc-dataseed1.bnbchain.org",
    "https://bsc-dataseed.binance.org",
    "https://bsc-dataseed1.defibit.io",
    "https://bsc-rpc.publicnode.com"
  ],
  // Deployed 2026-11-29 (BSC mainnet). The pair address is deterministic
  // (PancakeSwap V2 CREATE2, verified against the factory): the pair contract
  // itself is created later by PixiuMint.openPool() when the sale sells out,
  // at exactly this address.
  mint: "0xDc7B988ed3FB730d2bdE358d1B031ca831cbf80e",
  token: "0xF1958beD94fA5693eF5891E69a6B8023DF8beb14",
  pair: "0x01776fB6Bb7224D2bF2Ad25912BB4d274405901e",
  agentRegistry: "0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F",
  treasury: "0x1974C6944eC2283D8c358b2b5675E3c52551d63d",
  explorer: "https://bscscan.com",
  // Locked specification (mirrors the contract constants exactly).
  spec: {
    totalShares: 5000,
    freeShares: 500,
    freePerShare: 550,
    poolPerShare: 275,
    poolReserve: 1375000,
    totalSupply: 21000000,
    mintWindowSeconds: 864000, // 10 days
    // Paid blocks of 500 shares: price in BNB, tokens per share.
    blocks: [
      { price: 0.0005, tokens: 860 },
      { price: 0.001, tokens: 1720 },
      { price: 0.0015, tokens: 2580 },
      { price: 0.002, tokens: 3440 },
      { price: 0.0025, tokens: 4300 },
      { price: 0.003, tokens: 5160 },
      { price: 0.0035, tokens: 6020 },
      { price: 0.004, tokens: 6880 },
      { price: 0.0045, tokens: 7740 }
    ]
  }
};
