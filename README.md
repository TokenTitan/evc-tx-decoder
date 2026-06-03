# EVC Transaction Decoder

Dev tool for reading an Ethereum Vault Connector transaction on Plasma.

It prints:

- the transaction header
- the EVC entry point and atomic action count
- the decoded execution sequence
- EVC `CallWithContext` forwarded calls observed in logs
- ERC-20 financial flows relevant to the caller and its EVC sub-accounts

## Run

```bash
npm install
npm run decode:tx -- <txHash>
```

Optional RPC and caller override:

```bash
RPC_URL=<rpc-url> npm run decode:tx -- <txHash>
npm run decode:tx -- <txHash> --rpc <rpc-url> --caller <address>
```

Example:

```bash
npm run decode:tx -- 0x89f4f08b27a181436358c6fccef277950be041bab612b87636be72c4498621f8
```

## Notes

- Defaults to Plasma RPC: `https://rpc.plasma.to`.
- `--caller` defaults to `tx.from`.
- Caller flows include addresses with the same EVC owner prefix, so sub-account transfers are counted.
- Unknown external contract calls are shown by selector, but their ERC-20 effects still appear in the flow section.
- Amount labels use the target contract token metadata. The script does not resolve EVault underlying assets.

## Assumptions & Limitations

- The transaction is expected to be sent directly to the EVC, or to use a known EVC entry point such as `batch`, `call`, or `controlCollateral`.
- `permit(...)` and deeper re-entrant EVC calls are not expanded into the execution sequence.
- The execution sequence is decoded from top-level calldata and known `multicall(bytes[])` payloads. It is not a full internal call trace.
- `CallWithContext` logs are listed as an on-chain cross-check, but they do not include full calldata, only the target and selector.
- ERC-20 flows are computed from `Transfer` events only. Native XPL movement is not netted except for the gas fee paid by `tx.from`.
- If token metadata lookup fails, the script falls back to the token address label and assumes 18 decimals.
- Debt tokens are detected by `symbol` containing `debt`; this is a display hint, not protocol accounting.
