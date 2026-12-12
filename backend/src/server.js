import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { Networks, StrKey } from '@stellar/stellar-sdk';
import { config } from './config.js';
import {
  deleteCustomer,
  getCustomerByAccount,
  upsertCustomer,
} from './sep12Store.js';
import {
  createAndFundDemoDonorWallet,
  ensureFoundationOnChainKyb,
  getFoundationKybProof,
  getOrCreateFoundationKeypair,
  getTraceableDonations,
  submitTraceableDonation,
} from './stellar.js';
import {
  createMilestoneEscrow,
  donateViaTreasury,
  getContractsOverview,
  getTreasuryStats,
  listMilestoneEscrows,
  refundMilestoneEscrow,
  releaseMilestoneEscrow,
} from './soroban.js';

const app = express();

// Seguridad HTTP por defecto
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    frameguard: { action: 'deny' },
    noSniff: true,
  })
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || config.allowedOriginPattern.test(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Origen no permitido por CORS'));
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

app.use(express.json({ limit: '100kb' }));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes. Intenta nuevamente en unos minutos.' },
});
app.use(apiLimiter);

// Middleware de autenticación JWT (estilo SEP-10)
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token Bearer requerido (SEP-10/JWT).' });
  }
  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, config.jwtSecret, {
      algorithms: ['HS256'],
    });
    if (!payload.sub || !StrKey.isValidEd25519PublicKey(payload.sub)) {
      return res.status(401).json({ error: 'Token invalido.' });
    }
    req.authAccount = payload.sub;
    return next();
  } catch {
    return res.status(401).json({ error: 'Token expirado o invalido.' });
  }
}

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'semillas-de-amor-backend', network: 'testnet' });
});

// SEP-1: Archivo stellar.toml para verificación KYB de la Fundación
app.get('/.well-known/stellar.toml', (_req, res) => {
  const foundationKp = getOrCreateFoundationKeypair();
  const baseUrl = `http://${config.host}:${config.port}`;
  const toml = [
    'VERSION="2.0.0"',
    `NETWORK_PASSPHRASE="${Networks.TESTNET}"`,
    `KYC_SERVER="${baseUrl}/sep12"`,
    `WEB_AUTH_ENDPOINT="${baseUrl}/api/auth/token"`,
    `ACCOUNTS=["${foundationKp.publicKey()}"]`,
    '',
    '[DOCUMENTATION]',
    `ORG_NAME="${config.foundation.orgName}"`,
    `ORG_DBA="${config.foundation.orgDba}"`,
    `ORG_URL="https://${config.foundation.homeDomain}"`,
    `ORG_OFFICIAL_EMAIL="${config.foundation.officialEmail}"`,
    `ORG_DESCRIPTION="${config.foundation.description}"`,
    `ORG_LICENSING_AUTHORITY="Registro Entidades Sin Animo de Lucro"`,
    `ORG_LICENSE_NUMBER="${config.foundation.nit}"`,
  ].join('\n');

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(toml);
});

// Emisión de JWT para sesión de donante (demo SEP-10)
// TODO(security): En producción, implementar el reto criptográfico completo SEP-10 firmado por la wallet (ej. Freighter).
app.post('/api/auth/token', (req, res) => {
  const { account } = req.body || {};
  if (!account || !StrKey.isValidEd25519PublicKey(String(account))) {
    return res.status(400).json({ error: 'Cuenta Stellar (G...) invalida.' });
  }
  const token = jwt.sign({ sub: account }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: config.jwtExpiresIn,
  });
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ token, account, expiresIn: config.jwtExpiresIn });
});

// Crear wallet de donante en Testnet con Friendbot (facilita la demo de hackatón)
app.post('/api/donor/wallet', async (_req, res) => {
  try {
    const wallet = await createAndFundDemoDonorWallet();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(201).json(wallet);
  } catch (err) {
    console.error('[ERROR] /api/donor/wallet:', err.message);
    return res.status(502).json({ error: 'No se pudo crear/financiar la cuenta en Testnet.' });
  }
});

// Prueba KYB on-chain de la Fundación Semillas de Amor
app.get('/api/foundation/kyb', async (_req, res) => {
  try {
    const proof = await getFoundationKybProof();
    return res.json(proof);
  } catch (err) {
    console.error('[ERROR] /api/foundation/kyb:', err.message);
    return res.status(502).json({ error: 'No se pudo consultar la cuenta de la fundacion en Testnet.' });
  }
});

// ========================
// ESTÁNDAR SEP-12 (KYC API)
// ========================

// GET /sep12/customer
app.get('/sep12/customer', requireAuth, (req, res) => {
  const queryAccount = req.query.account ? String(req.query.account) : req.authAccount;
  if (queryAccount !== req.authAccount) {
    return res.status(403).json({ error: 'No autorizado para consultar otra cuenta.' });
  }
  const { sep12 } = getCustomerByAccount(req.authAccount);
  res.setHeader('Cache-Control', 'no-store');
  return res.json(sep12);
});

// PUT /sep12/customer
app.put('/sep12/customer', requireAuth, (req, res) => {
  const body = req.body || {};
  const targetAccount = body.account ? String(body.account) : req.authAccount;
  if (targetAccount !== req.authAccount) {
    return res.status(403).json({ error: 'No autorizado para modificar otra cuenta.' });
  }
  try {
    const result = upsertCustomer(req.authAccount, body);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(202).json({
      id: result.id,
      status: result.status,
      ...result.sep12,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// DELETE /sep12/customer/:account
app.delete('/sep12/customer/:account', requireAuth, (req, res) => {
  const targetAccount = String(req.params.account);
  if (targetAccount !== req.authAccount) {
    return res.status(403).json({ error: 'No autorizado para eliminar otra cuenta.' });
  }
  const deleted = deleteCustomer(req.authAccount);
  if (!deleted) {
    return res.status(404).json({ error: 'Cliente SEP-12 no encontrado.' });
  }
  return res.status(200).json({ status: 'DELETED' });
});

// ============================
// DONACIONES TRAZABLES STELLAR
// ============================

app.post('/api/donations', requireAuth, async (req, res) => {
  const { donorSecret, amountXlm } = req.body || {};
  const { record } = getCustomerByAccount(req.authAccount);

  if (!record || record.status !== 'ACCEPTED') {
    return res.status(403).json({
      error: 'Debes completar y aprobar tu registro KYC (SEP-12) antes de donar.',
    });
  }

  try {
    const txResult = await submitTraceableDonation({
      donorSecret: String(donorSecret || ''),
      amountXlm,
      customerId: record.id,
    });
    return res.status(201).json(txResult);
  } catch (err) {
    console.error('[ERROR] /api/donations:', err.message);
    return res.status(400).json({ error: err.message || 'Error al enviar donacion.' });
  }
});

app.get('/api/donations', async (_req, res) => {
  try {
    const donations = await getTraceableDonations(20);
    return res.json({ donations });
  } catch (err) {
    console.error('[ERROR] /api/donations GET:', err.message);
    return res.status(502).json({ error: 'No se pudo consultar el historial en Horizon Testnet.' });
  }
});

// =======================================
// CONTRATOS SOROBAN: TREASURY Y ESCROWS
// =======================================

app.get('/api/contracts', async (_req, res) => {
  try {
    const overview = getContractsOverview();
    if (!overview.deployed) {
      return res.json({ overview, treasury: null, escrows: [] });
    }
    const [treasury, escrows] = await Promise.all([
      getTreasuryStats(),
      listMilestoneEscrows(),
    ]);
    return res.json({ overview, treasury, escrows });
  } catch (err) {
    console.error('[ERROR] /api/contracts:', err.message);
    return res.status(502).json({ error: 'No se pudo consultar el estado de los contratos Soroban.' });
  }
});

app.post('/api/contracts/treasury/donate', requireAuth, async (req, res) => {
  const { donorSecret, campaignId, amountXlm } = req.body || {};
  const { record } = getCustomerByAccount(req.authAccount);

  if (!record || record.status !== 'ACCEPTED') {
    return res.status(403).json({
      error: 'Debes tener KYC SEP-12 aprobado (ACCEPTED) para donar al contrato Treasury.',
    });
  }

  try {
    const result = await donateViaTreasury({
      donorSecret: String(donorSecret || ''),
      campaignId,
      amountXlm,
    });
    return res.status(201).json(result);
  } catch (err) {
    console.error('[ERROR] /api/contracts/treasury/donate:', err.message);
    return res.status(400).json({ error: err.message || 'Error donando al contrato Treasury.' });
  }
});

app.post('/api/contracts/escrow', async (req, res) => {
  const { milestone, amountXlm, beneficiary } = req.body || {};
  try {
    const result = await createMilestoneEscrow({ milestone, amountXlm, beneficiary });
    return res.status(201).json(result);
  } catch (err) {
    console.error('[ERROR] /api/contracts/escrow:', err.message);
    return res.status(400).json({ error: err.message || 'Error creando escrow por hito.' });
  }
});

app.post('/api/contracts/escrow/:id/release', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID de escrow invalido.' });
  }
  try {
    const result = await releaseMilestoneEscrow(id);
    return res.json({ escrowId: id, status: 'Released', ...result });
  } catch (err) {
    console.error('[ERROR] /api/contracts/escrow/release:', err.message);
    return res.status(400).json({ error: err.message || 'Error liberando escrow.' });
  }
});

app.post('/api/contracts/escrow/:id/refund', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID de escrow invalido.' });
  }
  try {
    const result = await refundMilestoneEscrow(id);
    return res.json({ escrowId: id, status: 'Refunded', ...result });
  } catch (err) {
    console.error('[ERROR] /api/contracts/escrow/refund:', err.message);
    return res.status(400).json({ error: err.message || 'Error reembolsando escrow.' });
  }
});

// Inicializar cuenta de la fundación en Testnet al arrancar
app.listen(config.port, config.host, async () => {
  console.log(`[OK] Backend Semillas de Amor escuchando en http://${config.host}:${config.port}`);
  try {
    const kyb = await ensureFoundationOnChainKyb();
    console.log(`[OK] Cuenta KYB Fundacion lista en Testnet: ${kyb.publicKey}`);
  } catch (err) {
    console.warn('[WARN] No se pudo pre-inicializar KYB on-chain al arranque:', err.message);
  }
});
