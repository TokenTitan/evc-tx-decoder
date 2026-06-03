#!/usr/bin/env node
// EVC transaction report dev tool: sequence + caller financial flows.

import { Contract, JsonRpcProvider, formatUnits } from 'ethers';
import {
  ERC20_ABI,
  ERC20_INTERFACE,
  CALLWITHCONTEXT_TOPIC,
  TRANSFER_TOPIC,
  decodeCalldata,
  decodeLog,
  resolveSelector,
} from './lib/interfaces.mjs';

const CHAIN = { name: 'Plasma', chainId: 9745, rpc: 'https://rpc.plasma.to', native: 'XPL' };
const LINE = '='.repeat(72);
const tokenCache = new Map();

const short = (addr) => (addr ? `${addr.slice(0, 6)}...${addr.slice(-4)}` : 'none');
const selector = (data) => (data && data !== '0x' ? data.slice(0, 10) : 'empty');
const ownerPrefix = (addr) => addr.toLowerCase().slice(0, 40);

function parseArgs(argv) {
  const txHash = argv.find((arg) => /^0x[0-9a-fA-F]{64}$/.test(arg));
  const rpc = argv.includes('--rpc') ? argv[argv.indexOf('--rpc') + 1] : process.env.RPC_URL || CHAIN.rpc;
  const caller = argv.includes('--caller') ? argv[argv.indexOf('--caller') + 1] : null;
  if (!txHash) throw new Error('Usage: node script/decode-tx.mjs <txHash> [--rpc <url>] [--caller <address>]');
  return { txHash, rpc, caller };
}

async function tokenMeta(provider, tokenAddress) {
  const key = tokenAddress.toLowerCase();
  if (tokenCache.has(key)) return tokenCache.get(key);

  const fallback = { symbol: short(tokenAddress), decimals: 18 };
  try {
    const token = new Contract(tokenAddress, ERC20_ABI, provider);
    const [symbol, decimals] = await Promise.all([token.symbol(), token.decimals()]);
    const meta = { symbol: String(symbol), decimals: Number(decimals) };
    tokenCache.set(key, meta);
    return meta;
  } catch {
    tokenCache.set(key, fallback);
    return fallback;
  }
}

function fmtAmount(value, decimals = 18) {
  return formatUnits(value, decimals).replace(/\.0$/, '');
}

function batchItems(top, tx, caller) {
  if (top?.name === 'batch' || top?.name === 'batchRevert' || top?.name === 'batchSimulation') {
    return top.args.items.map((item) => ({
      target: item.targetContract,
      onBehalfOf: item.onBehalfOfAccount,
      value: item.value,
      data: item.data,
    }));
  }

  if (top?.name === 'call' || top?.name === 'controlCollateral') {
    return [
      {
        target: top.args.targetContract || top.args.targetCollateral,
        onBehalfOf: top.args.onBehalfOfAccount,
        value: top.args.value,
        data: top.args.data,
      },
    ];
  }

  return [{ target: tx.to, onBehalfOf: caller, value: tx.value || 0n, data: tx.data }];
}

async function describeCall(provider, target, data) {
  const decoded = decodeCalldata(data);
  if (!decoded) return [`${selector(data)} unresolved call`];

  if (decoded.name === 'multicall') {
    const lines = [`multicall with ${decoded.args.data.length} action(s)`];
    for (let i = 0; i < decoded.args.data.length; i++) {
      const [sub] = await describeCall(provider, target, decoded.args.data[i]);
      lines.push(`    ${i + 1}. ${sub}`);
    }
    return lines;
  }

  const meta = await tokenMeta(provider, target);
  const amount = decoded.args.amount ?? decoded.args.shares ?? decoded.args.value;
  const receiver = decoded.args.receiver ?? decoded.args.to ?? decoded.args.from ?? decoded.args.spender;

  if (amount != null) {
    const suffix = receiver ? ` -> ${short(receiver)}` : '';
    return [`${decoded.name} ${fmtAmount(amount, meta.decimals)} ${meta.symbol}${suffix}`];
  }

  return [`${decoded.name}()`];
}

async function printSequence(provider, items, chain) {
  const lines = ['[EXECUTION SEQUENCE]'];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const targetMeta = await tokenMeta(provider, item.target);
    const callLines = await describeCall(provider, item.target, item.data);
    lines.push(`${i + 1}. ${short(item.target)} (${targetMeta.symbol})`);
    lines.push(`   - On behalf of: ${short(item.onBehalfOf)}`);
    lines.push(`   - Native value: ${fmtAmount(item.value, 18)} ${chain.native}`);
    lines.push(`   - Action: ${callLines[0]}`);
    for (const extra of callLines.slice(1)) lines.push(`     ${extra}`);
  }
  return lines;
}

async function printForwardedCalls(provider, receipt) {
  const lines = [];
  let count = 0;

  for (const log of receipt.logs) {
    if ((log.topics[0] || '').toLowerCase() !== CALLWITHCONTEXT_TOPIC) continue;
    const parsed = decodeLog(log);
    if (parsed?.name !== 'CallWithContext') continue;

    const targetMeta = await tokenMeta(provider, parsed.args.targetContract);
    if (count === 0) lines.push('[EVC FORWARDED CALLS FROM LOGS]');
    lines.push(`${++count}. ${short(parsed.args.targetContract)} (${targetMeta.symbol})`);
    lines.push(`   - Action: ${resolveSelector(parsed.args.selector) || parsed.args.selector}`);
    lines.push(`   - On behalf of: ${short(parsed.args.onBehalfOfAccount)}`);
  }

  return lines;
}

async function printCallerFlows(provider, receipt, tx, caller, chain) {
  const net = new Map();
  const callerPrefix = ownerPrefix(caller);

  for (const log of receipt.logs) {
    if ((log.topics[0] || '').toLowerCase() !== TRANSFER_TOPIC) continue;

    let transfer;
    try {
      transfer = ERC20_INTERFACE.parseLog(log).args;
    } catch {
      continue;
    }

    const fromCaller = ownerPrefix(transfer.from) === callerPrefix;
    const toCaller = ownerPrefix(transfer.to) === callerPrefix;
    if (!fromCaller && !toCaller) continue;

    const token = log.address.toLowerCase();
    const prev = net.get(token) || 0n;
    net.set(token, prev + (toCaller ? transfer.value : 0n) - (fromCaller ? transfer.value : 0n));
  }

  const lines = ['[CALLER FINANCIAL FLOWS]'];
  const moved = [...net.entries()].filter(([, amount]) => amount !== 0n);

  if (!moved.length) lines.push('- No ERC-20 transfer touched the caller or its EVC sub-accounts.');

  for (const [token, amount] of moved) {
    const meta = await tokenMeta(provider, token);
    const sign = amount > 0n ? '+' : '-';
    const direction = amount > 0n ? 'INFLOW' : 'OUTFLOW';
    const abs = amount > 0n ? amount : -amount;
    const note = /debt/i.test(meta.symbol) ? ' (liability)' : '';
    lines.push(`- ${direction}: ${sign}${fmtAmount(abs, meta.decimals)} ${meta.symbol}${note}`);
  }

  if (caller === tx.from.toLowerCase()) {
    const fee = receipt.fee ?? receipt.gasUsed * (receipt.gasPrice ?? tx.gasPrice ?? 0n);
    lines.push(`- OUTFLOW: -${fmtAmount(fee, 18)} ${chain.native} (gas)`);
  }

  lines.push('');
  lines.push('NET POSITION:');
  lines.push(
    moved.length
      ? `- ${(
          await Promise.all(
            moved.map(async ([token, amount]) => {
              const meta = await tokenMeta(provider, token);
              const sign = amount > 0n ? '+' : '-';
              const abs = amount > 0n ? amount : -amount;
              return `${sign}${fmtAmount(abs, meta.decimals)} ${meta.symbol}`;
            })
          )
        ).join(' | ')}`
      : '- No net token movement detected.'
  );

  return lines;
}

async function main() {
  const { txHash, rpc, caller: callerArg } = parseArgs(process.argv.slice(2));
  const provider = new JsonRpcProvider(rpc);
  const [network, tx, receipt] = await Promise.all([
    provider.getNetwork(),
    provider.getTransaction(txHash),
    provider.getTransactionReceipt(txHash),
  ]);

  if (!tx || !receipt) throw new Error('transaction not found');

  const chain = Number(network.chainId) === CHAIN.chainId ? CHAIN : { name: `Chain ${network.chainId}`, native: 'native' };
  const caller = (callerArg || tx.from).toLowerCase();
  const top = decodeCalldata(tx.data, tx.value);
  const items = batchItems(top, tx, caller);

  const report = [
    LINE,
    `${chain.name.toUpperCase()} TRANSACTION REPORT (Chain ID: ${network.chainId})`,
    LINE,
    `Tx Hash: ${txHash}`,
    `Status:  ${receipt.status === 1 ? 'SUCCESS' : 'REVERTED'}`,
    `Caller:  ${caller}`,
    '',
    '[TRANSACTION SUMMARY]',
    `EVC entry point: ${top?.name || selector(tx.data)}`,
    `Atomic action count: ${items.length}`,
    '',
    ...(await printSequence(provider, items, chain)),
  ];

  const forwarded = await printForwardedCalls(provider, receipt);
  if (forwarded.length) report.push('', ...forwarded);
  report.push('', ...(await printCallerFlows(provider, receipt, tx, caller, chain)), LINE);

  console.log(report.join('\n'));
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
