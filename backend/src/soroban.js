import fs from 'node:fs';
import path from 'node:path';
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import { config } from './config.js';
import { getOrCreateFoundationKeypair } from './stellar.js';

const SOROBAN_RPC_URL = 'https://soroban-testnet.stellar.org';
const CONTRACTS_FILE = path.join(config.dataDir, 'contracts-testnet.json');
const ESCROW_INDEX_FILE = path.join(config.dataDir, 'escrows-index.json');
const STROOPS_PER_XLM = 10_000_000n;

const rpcServer = new rpc.Server(SOROBAN_RPC_URL);

export function loadContractsConfig() {
  if (!fs.existsSync(CONTRACTS_FILE)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(CONTRACTS_FILE, 'utf-8'));
}

function loadEscrowIndex() {
  if (!fs.existsSync(ESCROW_INDEX_FILE)) {
    return { nextId: 1, ids: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(ESCROW_INDEX_FILE, 'utf-8'));
  } catch {
    return { nextId: 1, ids: [] };
  }
}

function saveEscrowIndex(idx) {
  fs.writeFileSync(ESCROW_INDEX_FILE, JSON.stringify(idx, null, 2), { mode: 0o600 });
}

function xlmToStroops(amountXlm) {
  const num = Number(amountXlm);
  if (!Number.isFinite(num) || num <= 0 || num > 10000) {
    throw new Error('Monto XLM invalido.');
  }
  return BigInt(Math.round(num * 10_000_000));
}

function stroopsToXlm(stroops) {
  return (Number(BigInt(stroops || 0)) / Number(STROOPS_PER_XLM)).toFixed(2);
}

async function invokeSoroban({ contractId, method, args = [], signerKp, readOnly = false }) {
  const sourceKp = signerKp || getOrCreateFoundationKeypair();
  const account = await rpcServer.getAccount(sourceKp.publicKey());
  const contract = new Contract(contractId);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  if (readOnly) {
    const sim = await rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(sim.error || 'Error simulando contrato Soroban');
    }
    return sim.result?.retval ? scValToNative(sim.result.retval) : null;
  }

  const prepared = await rpcServer.prepareTransaction(tx);
  prepared.sign(sourceKp);
  const sendRes = await rpcServer.sendTransaction(prepared);

  if (sendRes.status === 'ERROR') {
    throw new Error('Error enviando transaccion Soroban');
  }

  for (let i = 0; i < 20; i += 1) {
    const statusRes = await rpcServer.getTransaction(sendRes.hash);
    if (statusRes.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        hash: sendRes.hash,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${sendRes.hash}`,
        returnValue: statusRes.returnValue ? scValToNative(statusRes.returnValue) : null,
      };
    }
    if (statusRes.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error('La transaccion Soroban fallo en la red.');
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  throw new Error('Tiempo de espera agotado confirmando transaccion Soroban.');
}

export function getContractsOverview() {
  const cfg = loadContractsConfig();
  if (!cfg) {
    return { deployed: false };
  }
  return {
    deployed: true,
    ...cfg,
    treasuryExplorerUrl: `https://stellar.expert/explorer/testnet/contract/${cfg.treasuryId}`,
    escrowExplorerUrl: `https://stellar.expert/explorer/testnet/contract/${cfg.escrowId}`,
  };
}

export async function getTreasuryStats() {
  const cfg = loadContractsConfig();
  if (!cfg) throw new Error('Contratos no desplegados.');

  const campaigns = ['NUTRICION', 'EDUCACION', 'SALUD'];
  const [totalRaised, ...balances] = await Promise.all([
    invokeSoroban({
      contractId: cfg.treasuryId,
      method: 'get_total_raised',
      readOnly: true,
    }),
    ...campaigns.map((c) =>
      invokeSoroban({
        contractId: cfg.treasuryId,
        method: 'get_campaign_balance',
        args: [nativeToScVal(c, { type: 'symbol' })],
        readOnly: true,
      })
    ),
  ]);

  return {
    treasuryId: cfg.treasuryId,
    totalRaisedXlm: stroopsToXlm(totalRaised),
    campaigns: campaigns.map((name, i) => ({
      name,
      balanceXlm: stroopsToXlm(balances[i]),
    })),
  };
}

export async function registerDonorKycOnChain(donorAccount, customerId) {
  const cfg = loadContractsConfig();
  if (!cfg) throw new Error('Contratos no desplegados.');

  const shortSym = `KYC${String(customerId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}`;
  return invokeSoroban({
    contractId: cfg.treasuryId,
    method: 'register_kyc_donor',
    args: [
      new Address(donorAccount).toScVal(),
      nativeToScVal(shortSym, { type: 'symbol' }),
    ],
    signerKp: getOrCreateFoundationKeypair(),
  });
}

export async function donateViaTreasury({ donorSecret, campaignId, amountXlm }) {
  const cfg = loadContractsConfig();
  if (!cfg) throw new Error('Contratos no desplegados.');
  if (!StrKey.isValidEd25519SecretSeed(donorSecret)) {
    throw new Error('Llave secreta invalida.');
  }

  const allowedCampaigns = ['NUTRICION', 'EDUCACION', 'SALUD'];
  const cleanCampaign = String(campaignId || '').toUpperCase();
  if (!allowedCampaigns.includes(cleanCampaign)) {
    throw new Error('Campana invalida. Usa NUTRICION, EDUCACION o SALUD.');
  }

  const donorKp = Keypair.fromSecret(donorSecret);
  const amountStroops = xlmToStroops(amountXlm);

  // Asegurar que el donante este registrado on-chain en el contrato Treasury
  const verifiedOnChain = await invokeSoroban({
    contractId: cfg.treasuryId,
    method: 'is_kyc_verified',
    args: [new Address(donorKp.publicKey()).toScVal()],
    readOnly: true,
  });

  if (!verifiedOnChain) {
    await registerDonorKycOnChain(donorKp.publicKey(), donorKp.publicKey().slice(0, 8));
  }

  const res = await invokeSoroban({
    contractId: cfg.treasuryId,
    method: 'donate',
    args: [
      new Address(donorKp.publicKey()).toScVal(),
      nativeToScVal(cleanCampaign, { type: 'symbol' }),
      nativeToScVal(amountStroops, { type: 'i128' }),
    ],
    signerKp: donorKp,
  });

  return {
    ...res,
    campaign: cleanCampaign,
    amountXlm: Number(amountXlm).toFixed(2),
    donor: donorKp.publicKey(),
  };
}

export async function createMilestoneEscrow({ milestone, amountXlm, beneficiary }) {
  const cfg = loadContractsConfig();
  if (!cfg) throw new Error('Contratos no desplegados.');

  const foundationKp = getOrCreateFoundationKeypair();
  const cleanMilestone = String(milestone || 'UTILES')
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '')
    .slice(0, 12);
  if (!cleanMilestone) throw new Error('Nombre de hito invalido.');

  const beneficiaryAddr =
    beneficiary && StrKey.isValidEd25519PublicKey(beneficiary)
      ? beneficiary
      : foundationKp.publicKey();

  const amountStroops = xlmToStroops(amountXlm);
  const idx = loadEscrowIndex();
  const escrowId = idx.nextId;

  const res = await invokeSoroban({
    contractId: cfg.escrowId,
    method: 'create_escrow',
    args: [
      nativeToScVal(BigInt(escrowId), { type: 'u64' }),
      new Address(foundationKp.publicKey()).toScVal(),
      new Address(beneficiaryAddr).toScVal(),
      new Address(foundationKp.publicKey()).toScVal(),
      new Address(cfg.xlmSac).toScVal(),
      nativeToScVal(amountStroops, { type: 'i128' }),
      nativeToScVal(cleanMilestone, { type: 'symbol' }),
    ],
    signerKp: foundationKp,
  });

  idx.nextId = escrowId + 1;
  idx.ids.unshift(escrowId);
  saveEscrowIndex(idx);

  return {
    escrowId,
    milestone: cleanMilestone,
    amountXlm: Number(amountXlm).toFixed(2),
    beneficiary: beneficiaryAddr,
    ...res,
  };
}

export async function listMilestoneEscrows() {
  const cfg = loadContractsConfig();
  if (!cfg) return [];

  const idx = loadEscrowIndex();
  const results = [];

  for (const id of idx.ids.slice(0, 15)) {
    try {
      const rec = await invokeSoroban({
        contractId: cfg.escrowId,
        method: 'get_escrow',
        args: [nativeToScVal(BigInt(id), { type: 'u64' })],
        readOnly: true,
      });
      if (rec) {
        const statusName = Array.isArray(rec.status) ? rec.status[0] : String(rec.status);
        results.push({
          escrowId: id,
          milestone: String(rec.milestone),
          amountXlm: stroopsToXlm(rec.amount),
          beneficiary: String(rec.beneficiary),
          status: statusName,
        });
      }
    } catch {
      // Ignorar escrows no encontrados
    }
  }

  return results;
}

export async function releaseMilestoneEscrow(escrowId) {
  const cfg = loadContractsConfig();
  if (!cfg) throw new Error('Contratos no desplegados.');
  return invokeSoroban({
    contractId: cfg.escrowId,
    method: 'approve_and_release',
    args: [nativeToScVal(BigInt(escrowId), { type: 'u64' })],
    signerKp: getOrCreateFoundationKeypair(),
  });
}

export async function refundMilestoneEscrow(escrowId) {
  const cfg = loadContractsConfig();
  if (!cfg) throw new Error('Contratos no desplegados.');
  return invokeSoroban({
    contractId: cfg.escrowId,
    method: 'refund',
    args: [nativeToScVal(BigInt(escrowId), { type: 'u64' })],
    signerKp: getOrCreateFoundationKeypair(),
  });
}

