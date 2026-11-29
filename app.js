// PIXIU site logic — dependency-free.
// All live data comes from authoritative eth_call reads (raw JSON-RPC, batched
// at <=10 calls per request, UI renders before probing finishes). No event-log
// scanning is used anywhere. Wallet actions go through the injected provider.
(function () {
  "use strict";
  const CFG = window.PIXIU_CONFIG;
  const SPEC = CFG.spec;
  const $ = (id) => document.getElementById(id);
  const LIVE = typeof CFG.mint === "string" && CFG.mint.length === 42;

  // ---------------- tiny ABI helpers (uint256 / bool / address only) --------
  const SEL = {
    totalMinted: "0xa2309ff8", freeMinted: "0xd10a1a2b", pendingBnb: "0x2645cf66",
    pendingTokens: "0xc47d7029", mintDeadline: "0xd4e78086", mintStartTime: "0x931e2e49",
    opened: "0x5f88eade", paused: "0x5c975abb", genesisFinalized: "0x4421d5f5",
    costOf: "0xfd326592", walletStatus: "0x4d6d0af8", token: "0xfc0c546a",
    pair: "0xa8aa1b31", claimFree: "0xf366afc9", mint: "0x836a1040",
    freeClaimed: "0x0668f9a5", totalSupply: "0x18160ddd", balanceOf: "0x70a08231"
  };
  const u256 = (n) => BigInt(n).toString(16).padStart(64, "0");
  const addrWord = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const wordAt = (hex, i) => BigInt("0x" + hex.slice(2 + i * 64, 2 + (i + 1) * 64));
  const boolAt = (hex, i) => wordAt(hex, i) !== 0n;
  const addrAt = (hex, i) => "0x" + hex.slice(2 + i * 64 + 24, 2 + (i + 1) * 64);

  async function rpcBatch(calls) {
    // calls: [{to, data}] -> array of hex results (or null per failed call)
    const body = calls.map((c, i) => ({ jsonrpc: "2.0", id: i, method: "eth_call", params: [{ to: c.to, data: c.data }, "latest"] }));
    let lastErr = null;
    for (const url of CFG.rpc) {
      try {
        // Per-endpoint timeout: a hanging public RPC must not freeze the
        // fallback loop (and with it the live panel) forever.
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 10000);
        let r;
        try {
          r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
        } finally { clearTimeout(timer); }
        if (!r.ok) throw new Error("http " + r.status);
        const out = await r.json();
        const arr = Array.isArray(out) ? out : [out];
        const res = new Array(calls.length).fill(null);
        for (const item of arr) res[item.id] = item.result || null;
        return res;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("all RPCs failed");
  }

  // ---------------- formatting ---------------------------------------------
  const fmtInt = (n) => Number(n).toLocaleString("en-US");
  const fmtBnb = (wei) => {
    const v = Number(wei) / 1e18;
    return (v >= 100 ? v.toFixed(2) : v >= 1 ? v.toFixed(3) : v.toFixed(4)) + " BNB";
  };
  const fmtTok = (wei) => fmtInt(Math.round(Number(wei) / 1e18)) + " PIXIU";

  function blockOf(minted) {
    // minted = totalMinted so far; returns {kind:'free'|'paid'|'done', idx, priceBnb, tokens}
    if (minted >= SPEC.totalShares) return { kind: "done" };
    if (minted < SPEC.freeShares) return { kind: "free", left: SPEC.freeShares - minted };
    const idx = Math.floor((minted - SPEC.freeShares) / 500);
    const b = SPEC.blocks[idx];
    return { kind: "paid", idx, priceBnb: b.price, tokens: b.tokens, leftInBlock: 500 - ((minted - SPEC.freeShares) % 500) };
  }

  // ---------------- ladder table --------------------------------------------
  (function renderLadder() {
    const tb = document.querySelector("#ladderTable tbody");
    let rows = "";
    SPEC.blocks.forEach((b, i) => {
      const from = SPEC.freeShares + i * 500 + 1, to = SPEC.freeShares + (i + 1) * 500;
      const perTok = b.price / b.tokens;
      rows += `<tr data-block="${i}"><td>#${fmtInt(from)} – #${fmtInt(to)}</td><td>${b.price.toFixed(4)} BNB</td><td>${fmtInt(b.tokens)}</td><td>${perTok.toFixed(9)} BNB</td><td>${(b.price * 500).toFixed(2)} BNB</td></tr>`;
    });
    tb.innerHTML = rows;
  })();

  // ---------------- live state ----------------------------------------------
  const ZERO_ADDR = "0x0000000000000000000000000000000000000000";
  const state = { minted: null, freeMinted: null, pendingBnb: 0n, pendingTokens: 0n, deadline: 0, start: 0, opened: false, pair: null, paused: true, genesis: false, account: null, agent: null, costWei: null };
  // opened() only means the sale sold out; the pool is truly live once the
  // treasury's openPool() step has created the pair.
  const poolLive = () => state.opened && !!state.pair && state.pair !== ZERO_ADDR;

  function renderStatic() {
    $("phasePill").textContent = LIVE ? "loading…" : "Awaiting launch";
    // In LIVE mode show a dash until the first real read lands — printing "0"
    // here would state a minted count we have not actually read yet.
    $("mintedLabel").textContent = LIVE ? "—" : "0";
    $("freeLabel").textContent = LIVE ? "—" : "500 free shares available";
    $("statBlock").textContent = "Free block";
    $("statPrice").textContent = "Free";
    $("statTokens").textContent = "550 PIXIU";
    $("statParked").textContent = "0 BNB · 0 PIXIU";
    $("countdown").textContent = LIVE ? "—" : "starts at launch (10 days)";
    if (!LIVE) $("mintMsg").innerHTML = "The mint contract is not live yet. The full specification above is final — this panel activates the moment the contract address is published.";
  }

  function render() {
    if (state.minted === null) return renderStatic();
    const minted = state.minted;
    const blk = blockOf(minted);
    $("progressBar").style.width = (minted / SPEC.totalShares * 100).toFixed(2) + "%";
    $("mintedLabel").textContent = fmtInt(minted);
    $("freeLabel").textContent = state.freeMinted >= SPEC.freeShares
      ? "free block complete (" + fmtInt(state.freeMinted) + "/500 claimed)"
      : fmtInt(state.freeMinted) + "/500 free shares claimed";
    if (poolLive()) { $("phasePill").textContent = "Pool open — trading live"; }
    else if (state.opened) { $("phasePill").textContent = "Sold out — pool opening"; }
    else if (!state.genesis) { $("phasePill").textContent = "Launching"; }
    else if (state.paused) { $("phasePill").textContent = "Mint paused"; }
    else if (blk.kind === "free") { $("phasePill").textContent = "Free phase"; }
    else if (blk.kind === "done") { $("phasePill").textContent = "Sold out"; }
    else { $("phasePill").textContent = "Paid phase — block " + (blk.idx + 1) + " of 9"; }
    if (blk.kind === "done") {
      $("statBlock").textContent = "Sold out"; $("statPrice").textContent = "—"; $("statTokens").textContent = "—";
    } else if (blk.kind === "free") {
      $("statBlock").textContent = "Free block"; $("statPrice").textContent = "Free"; $("statTokens").textContent = "550 PIXIU";
    } else {
      $("statBlock").textContent = "Block " + (blk.idx + 1) + " · " + blk.leftInBlock + " left";
      $("statPrice").textContent = blk.priceBnb.toFixed(4) + " BNB";
      $("statTokens").textContent = fmtInt(blk.tokens) + " PIXIU";
    }
    $("statParked").textContent = poolLive() ? "Seeded into the pool" : fmtBnb(state.pendingBnb) + " · " + fmtTok(state.pendingTokens);
    $("poolStatus").innerHTML = poolLive()
      ? "Pool: <b>open</b> — trading live on PancakeSwap V2"
      : state.opened
        ? "Pool: <b>sold out</b> — opening in progress"
        : "Pool: opens at 5,000/5,000 shares";
    document.querySelectorAll("#ladderTable tbody tr").forEach((tr) => {
      const i = Number(tr.dataset.block);
      tr.classList.toggle("done", blk.kind === "done" || (blk.kind === "paid" && i < blk.idx));
      tr.classList.toggle("active", blk.kind === "paid" && i === blk.idx);
    });
    updateWalletPanel();
    updateQuote();
  }

  async function refresh() {
    if (!LIVE) { renderStatic(); return; }
    try {
      const res = await rpcBatch([
        { to: CFG.mint, data: SEL.totalMinted }, { to: CFG.mint, data: SEL.freeMinted },
        { to: CFG.mint, data: SEL.pendingBnb }, { to: CFG.mint, data: SEL.pendingTokens },
        { to: CFG.mint, data: SEL.mintDeadline }, { to: CFG.mint, data: SEL.mintStartTime },
        { to: CFG.mint, data: SEL.opened }, { to: CFG.mint, data: SEL.paused },
        { to: CFG.mint, data: SEL.genesisFinalized }, { to: CFG.mint, data: SEL.pair }
      ]);
      if (res[0]) state.minted = Number(wordAt(res[0], 0));
      if (res[1]) state.freeMinted = Number(wordAt(res[1], 0));
      if (res[2]) state.pendingBnb = wordAt(res[2], 0);
      if (res[3]) state.pendingTokens = wordAt(res[3], 0);
      if (res[4]) state.deadline = Number(wordAt(res[4], 0));
      if (res[5]) state.start = Number(wordAt(res[5], 0));
      if (res[6]) state.opened = boolAt(res[6], 0);
      if (res[7]) state.paused = boolAt(res[7], 0);
      if (res[8]) state.genesis = boolAt(res[8], 0);
      if (res[9]) state.pair = addrAt(res[9], 0);
      render();
    } catch (e) { /* keep last render; next tick retries */ }
  }

  // countdown
  setInterval(() => {
    if (!LIVE || !state.deadline) return;
    const left = state.deadline - Math.floor(Date.now() / 1000);
    if (poolLive()) { $("countdown").textContent = "pool open"; return; }
    if (state.opened) { $("countdown").textContent = "sold out — pool opening"; return; }
    if (left <= 0) { $("countdown").textContent = "deadline reached — valve available"; return; }
    const d = Math.floor(left / 86400), h = Math.floor(left % 86400 / 3600), m = Math.floor(left % 3600 / 60), s = left % 60;
    $("countdown").textContent = d + "d " + h + "h " + m + "m " + s + "s";
  }, 1000);

  // ---------------- wallet ----------------------------------------------------
  let provider = null;
  async function connect() {
    if (!window.ethereum) { $("mintMsg").innerHTML = "<span class='warn'>No wallet found. Open this page in a wallet browser (e.g. Binance Wallet) to mint.</span>"; return; }
    provider = window.ethereum;
    try {
      const accs = await provider.request({ method: "eth_requestAccounts" });
      state.account = accs[0];
      const chain = await provider.request({ method: "eth_chainId" });
      if (parseInt(chain, 16) !== CFG.chainId) {
        try { await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + CFG.chainId.toString(16) }] }); }
        catch (e) { $("mintMsg").innerHTML = "<span class='warn'>Please switch your wallet to BNB Chain (56).</span>"; }
      }
      $("walletStatus").innerHTML = "Wallet: <b>" + state.account.slice(0, 6) + "…" + state.account.slice(-4) + "</b>";
      $("btnConnect").textContent = "Connected";
      await refreshAgent();
    } catch (e) { $("mintMsg").textContent = "Wallet connection was rejected."; }
  }

  async function refreshAgent() {
    if (!LIVE || !state.account) { updateWalletPanel(); return; }
    try {
      const res = await rpcBatch([{ to: CFG.mint, data: SEL.walletStatus + addrWord(state.account) }]);
      if (!res[0]) return;
      const ok = boolAt(res[0], 0), id = wordAt(res[0], 1), mintedPaid = Number(wordAt(res[0], 2)), quota = Number(wordAt(res[0], 3));
      state.agent = { ok, id, mintedPaid, quota };
      if (ok) {
        const fc = await rpcBatch([{ to: CFG.mint, data: SEL.freeClaimed + u256(id) }]);
        state.agent.freeUsed = fc[0] ? boolAt(fc[0], 0) : false;
      }
      updateWalletPanel();
    } catch (e) { /* ignore */ }
  }

  function updateWalletPanel() {
    const a = state.agent;
    if (!state.account) { $("agentStatus").textContent = "Agent ID: —"; }
    else if (!LIVE) { $("agentStatus").textContent = "Agent ID: checked at launch"; }
    else if (!a) { $("agentStatus").textContent = "Agent ID: checking…"; }
    else if (!a.ok) { $("agentStatus").innerHTML = "Agent ID: <b>none found for this wallet</b>"; }
    else { $("agentStatus").innerHTML = "Agent ID: <b>verified</b> · paid " + a.mintedPaid + "/" + a.quota; }

    const canFree = LIVE && state.account && a && a.ok && !a.freeUsed && state.minted !== null && state.minted < SPEC.freeShares && !state.paused && state.genesis;
    $("btnFree").disabled = !canFree;
    if (!LIVE) $("freeStatus").textContent = "Available at launch";
    else if (!state.account) $("freeStatus").textContent = "Connect a wallet to check eligibility";
    else if (a && a.ok && a.freeUsed) $("freeStatus").textContent = "Free share already claimed by this Agent ID";
    else if (state.minted !== null && state.minted >= SPEC.freeShares) $("freeStatus").textContent = "Free block complete";
    else if (canFree) $("freeStatus").textContent = "Eligible — claim your 550 PIXIU";
    else $("freeStatus").textContent = "Not eligible with this wallet";

    const blk = state.minted === null ? null : blockOf(state.minted);
    const canMint = LIVE && state.account && a && a.ok && blk && blk.kind === "paid" && !state.paused && (a.quota - a.mintedPaid) > 0;
    $("btnMint").disabled = !canMint;
  }

  async function updateQuote() {
    const q = Math.max(1, Math.min(20, parseInt($("qty").value || "1", 10)));
    if (!LIVE || state.minted === null || blockOf(state.minted).kind !== "paid") {
      $("mintQuote").textContent = "Cost: —"; state.costWei = null; return;
    }
    try {
      const res = await rpcBatch([{ to: CFG.mint, data: SEL.costOf + u256(q) }]);
      if (res[0]) { state.costWei = wordAt(res[0], 0); $("mintQuote").innerHTML = "Cost: <b>" + fmtBnb(state.costWei) + "</b> for " + q + " share" + (q > 1 ? "s" : ""); }
    } catch (e) { /* ignore */ }
  }

  async function sendTx(data, valueWei) {
    const tx = { from: state.account, to: CFG.mint, data, value: "0x" + (valueWei || 0n).toString(16) };
    return provider.request({ method: "eth_sendTransaction", params: [tx] });
  }

  $("btnConnect").addEventListener("click", connect);
  $("btnFree").addEventListener("click", async () => {
    if (!provider) return connect();
    try {
      $("mintMsg").textContent = "Confirm the free claim in your wallet…";
      const h = await sendTx(SEL.claimFree, 0n);
      $("mintMsg").innerHTML = "Free share claimed. Tx: <a href='" + CFG.explorer + "/tx/" + h + "' target='_blank' rel='noopener'>" + h.slice(0, 18) + "…</a>";
      setTimeout(() => { refresh(); refreshAgent(); }, 2500);
    } catch (e) { $("mintMsg").innerHTML = "<span class='warn'>Claim failed or was rejected. If this wallet has no Agent ID, or its free share was already claimed, the contract rejects the claim.</span>"; }
  });
  $("btnMint").addEventListener("click", async () => {
    if (!provider) return connect();
    const q = Math.max(1, Math.min(20, parseInt($("qty").value || "1", 10)));
    if (state.costWei === null) { await updateQuote(); if (state.costWei === null) return; }
    const data = SEL.mint + u256(q) + addrWord("0x0000000000000000000000000000000000000000") + u256(state.costWei);
    try {
      $("mintMsg").textContent = "Confirm the mint in your wallet…";
      const h = await sendTx(data, state.costWei);
      $("mintMsg").innerHTML = "Mint submitted. Tx: <a href='" + CFG.explorer + "/tx/" + h + "' target='_blank' rel='noopener'>" + h.slice(0, 18) + "…</a>";
      setTimeout(() => { refresh(); refreshAgent(); }, 2500);
    } catch (e) { $("mintMsg").innerHTML = "<span class='warn'>Mint failed or was rejected. Check your quota (20 paid per Agent ID) and that the free block is complete.</span>"; }
  });
  $("qtyMinus").addEventListener("click", () => { $("qty").value = Math.max(1, parseInt($("qty").value || "1", 10) - 1); updateQuote(); });
  $("qtyPlus").addEventListener("click", () => { $("qty").value = Math.min(20, parseInt($("qty").value || "1", 10) + 1); updateQuote(); });
  $("qty").addEventListener("change", updateQuote);
  if (window.ethereum) window.ethereum.on && window.ethereum.on("accountsChanged", () => location.reload());

  // contract footer
  if (LIVE) {
    $("footContracts").innerHTML =
      "Mint: <a href='" + CFG.explorer + "/address/" + CFG.mint + "' target='_blank' rel='noopener'>" + CFG.mint + "</a><br>" +
      "Token: <a href='" + CFG.explorer + "/address/" + CFG.token + "' target='_blank' rel='noopener'>" + CFG.token + "</a><br>" +
      "Pair: <a href='" + CFG.explorer + "/address/" + CFG.pair + "' target='_blank' rel='noopener'>" + CFG.pair + "</a>";
    $("contractLine").innerHTML = "Mint contract: <span class='mono'>" + CFG.mint + "</span> — verified source on BscScan.";
  }

  // ---------------- 4D stage: tilt, parallax, particles -----------------------
  const stage = $("stage");
  if (stage && matchMedia("(pointer:fine)").matches) {
    document.querySelector(".hero").addEventListener("mousemove", (e) => {
      const r = stage.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      stage.style.transform = "rotateY(" + (x * 7) + "deg) rotateX(" + (-y * 7) + "deg)";
    });
    document.querySelector(".hero").addEventListener("mouseleave", () => { stage.style.transform = ""; });
  }
  document.querySelectorAll(".tilt").forEach((el) => {
    el.addEventListener("mousemove", (e) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      el.style.transform = "perspective(800px) rotateY(" + (x * 5) + "deg) rotateX(" + (-y * 5) + "deg) translateY(-2px)";
    });
    el.addEventListener("mouseleave", () => { el.style.transform = ""; });
  });
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) e.target.classList.add("in"); }), { threshold: 0.12 });
  document.querySelectorAll("section .panel, section details").forEach((el) => { el.classList.add("reveal"); io.observe(el); });

  (function particles() {
    const c = $("particles"), ctx = c.getContext("2d");
    let w, h, coins = [];
    function size() {
      w = c.width = innerWidth; h = c.height = innerHeight;
      coins = Array.from({ length: Math.min(46, Math.floor(w / 34)) }, () => ({
        x: Math.random() * w, y: Math.random() * h, r: 0.8 + Math.random() * 2.1,
        s: 0.12 + Math.random() * 0.4, drift: (Math.random() - 0.5) * 0.22, ph: Math.random() * Math.PI * 2
      }));
    }
    size(); addEventListener("resize", size);
    (function tick(t) {
      ctx.clearRect(0, 0, w, h);
      for (const p of coins) {
        p.y -= p.s; p.x += p.drift + Math.sin(t / 1600 + p.ph) * 0.12;
        if (p.y < -6) { p.y = h + 6; p.x = Math.random() * w; }
        const tw = 0.45 + 0.55 * Math.abs(Math.sin(t / 900 + p.ph));
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(232,182,76," + (0.5 * tw).toFixed(3) + ")"; ctx.fill();
      }
      requestAnimationFrame(tick);
    })(0);
  })();

  renderStatic();
  refresh();
  setInterval(refresh, 30000);
})();
