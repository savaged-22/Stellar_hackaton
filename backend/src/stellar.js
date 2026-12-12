import fs from 'node:fs';
import path from 'node:path';
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { config } from './config.js';
import { getCustomerByAccount, getCustomerByShortId, toPublicDonorSummary } from './sep12Store.js';

const FOUNDATION_KEY_FILE = path.join(config.dataDir, 'foundation-testnet.json');
const horizon = new Horizon.Server(config.horizonUrl);

function ensureDataDir() {
  if (!fs.existsSync(config.dataDir)) {
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  }
}

async function fundWithFriendbot(publicKey) {
  const url = `${config.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const text = await res.text();
    // Si ya fue financiada antes, Friendbot puede devolver 400; verificamos cuenta igualmente.
    if (!text.includes('createAccountAlreadyExist')) {
      throw new Error(`Friendbot error (${res.status}): ${text.slice(0, 180)}`);
    }
  }
}

export function getOrCreateFoundationKeypair() {
  ensureDataDir();
  if (fs.existsSync(FOUNDATION_KEY_FILE)) {
    const saved = JSON.parse(fs.readFileSync(FOUNDATION_KEY_FILE, 'utf-8'));
    return Keypair.fromSecret(saved.secret);
  }
  // TODO(security): En producción, la llave de la fundación debe vivir en KMS/HSM/Multisig.
  const pair = Keypair.random();
  fs.writeFileSync(
    FOUNDATION_KEY_FILE,
    JSON.stringify({ publicKey: pair.publicKey(), secret: pair.secret() }, null, 2),
    { mode: 0o600 }
  );
  return pair;
}

export async function ensureFoundationOnChainKyb() {
  const foundationKp = getOrCreateFoundationKeypair();
  let account;
  try {
    account = await horizon.loadAccount(foundationKp.publicKey());
  } catch {
    await fundWithFriendbot(foundationKp.publicKey());
    account = await horizon.loadAccount(foundationKp.publicKey());
  }

  const hasHomeDomain = account.home_domain === config.foundation.homeDomain;
  const hasKybStatus = Boolean(account.data_attr?.kyb_status);

  if (!hasHomeDomain || !hasKybStatus) {
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.setOptions({
          homeDomain: config.foundation.homeDomain,
        })
      )
      .addOperation(
        Operation.manageData({
          name: 'kyb_status',
          value: 'VERIFIED',
        })
      )
      .addOperation(
        Operation.manageData({
          name: 'kyb_org',
          value: config.foundation.orgName,
        })
      )
      .addOperation(
        Operation.manageData({
          name: 'kyb_nit',
          value: config.foundation.nit,
        })
      )
      .setTimeout(30)
      .build();

    tx.sign(foundationKp);
    await horizon.submitTransaction(tx);
    account = await horizon.loadAccount(foundationKp.publicKey());
  }

  return {
    publicKey: foundationKp.publicKey(),
    account,
  };
}

export async function getFoundationKybProof() {
  const { publicKey, account } = await ensureFoundationOnChainKyb();
  const decodedData = {};
  for (const [key, b64] of Object.entries(account.data_attr || {})) {
    decodedData[key] = Buffer.from(b64, 'base64').toString('utf-8');
  }
  const xlmBalance =
    account.balances.find((b) => b.asset_type === 'native')?.balance || '0';

  return {
    organization: config.foundation.orgName,
    dba: config.foundation.orgDba,
    nit: config.foundation.nit,
    description: config.foundation.description,
    officialEmail: config.foundation.officialEmail,
    network: 'Stellar Testnet',
    publicKey,
    homeDomain: account.home_domain || null,
    onChainData: decodedData,
    kybVerified:
      account.home_domain === config.foundation.homeDomain &&
      decodedData.kyb_status === 'VERIFIED',
    balanceXlm: xlmBalance,
    stellarTomlUrl: `http://${config.host}:${config.port}/.well-known/stellar.toml`,
    explorerUrl: `https://stellar.expert/explorer/testnet/account/${publicKey}`,
  };
}

export async function createAndFundDemoDonorWallet() {
  const donorKp = Keypair.random();
  await fundWithFriendbot(donorKp.publicKey());
  return {
    publicKey: donorKp.publicKey(),
    secret: donorKp.secret(),
    network: 'Stellar Testnet',
    explorerUrl: `https://stellar.expert/explorer/testnet/account/${donorKp.publicKey()}`,
  };
}

export async function submitTraceableDonation({ donorSecret, amountXlm, customerId }) {
  if (!StrKey.isValidEd25519SecretSeed(donorSecret)) {
    throw new Error('Llave secreta Stellar invalida.');
  }
  const numericAmount = Number(amountXlm);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 10000) {
    throw new Error('Monto invalido. Debe ser mayor a 0 y menor o igual a 10000 XLM.');
  }

  const donorKp = Keypair.fromSecret(donorSecret);
  const { publicKey: foundationPublicKey } = await ensureFoundationOnChainKyb();
  const donorAccount = await horizon.loadAccount(donorKp.publicKey());

  // Memo de hasta 28 bytes con referencia trazable al KYC SEP-12
  const memoText = `KYC:${String(customerId).slice(0, 12)}`;

  const tx = new TransactionBuilder(donorAccount, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: foundationPublicKey,
        asset: Asset.native(),
        amount: numericAmount.toFixed(7),
      })
    )
    .addMemo(Memo.text(memoText))
    .setTimeout(30)
    .build();

  tx.sign(donorKp);
  const result = await horizon.submitTransaction(tx);

  return {
    hash: result.hash,
    ledger: result.ledger,
    memo: memoText,
    from: donorKp.publicKey(),
    to: foundationPublicKey,
    amountXlm: numericAmount.toFixed(2),
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${result.hash}`,
  };
}

export async function getTraceableDonations(limit = 20) {
  const { publicKey: foundationPublicKey } = await ensureFoundationOnChainKyb();

  const paymentsPage = await horizon
    .payments()
    .forAccount(foundationPublicKey)
    .order('desc')
    .limit(limit)
    .call();

  const donations = [];
  for (const record of paymentsPage.records) {
    if (record.type !== 'payment' || record.to !== foundationPublicKey) {
      continue;
    }

    let memo = '';
    try {
      const tx = await record.transaction();
      memo = tx.memo || '';
    } catch {
      memo = '';
    }

    let donorKyc = null;
    if (memo.startsWith('KYC:')) {
      const shortId = memo.slice(4);
      const byId = getCustomerByShortId(shortId);
      if (byId) donorKyc = toPublicDonorSummary(byId);
    }
    if (!donorKyc) {
      const { record: byAccount } = getCustomerByAccount(record.from);
      if (byAccount) donorKyc = toPublicDonorSummary(byAccount);
    }

    donations.push({
      id: record.id,
      hash: record.transaction_hash,
      createdAt: record.created_at,
      from: record.from,
      to: record.to,
      amount: record.amount,
      asset: record.asset_type === 'native' ? 'XLM' : record.asset_code,
      memo,
      donorKyc,
      explorerUrl: `https://stellar.expert/explorer/testnet/tx/${record.transaction_hash}`,
    });
  }

  return donations;
}
